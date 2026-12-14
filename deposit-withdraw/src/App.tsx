// One card: a user signed in with Privy, their embedded Solana wallet, a Deposit tab and a
// Withdraw tab, each with a Private toggle. The Invisible SDK runs on the server
// (server/operations.ts); this page asks, shows what the server reports, and hands the wallet the
// one transaction the server built when a withdrawal must be paid.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppState, Created, Environment, OperationView } from "../shared/api.ts";
import { api, ApiFailure, failureText, setAccessTokenSource } from "./api.ts";
import { BALANCE_UNKNOWN_TEXT, isActive, statusBadge } from "./copy.ts";
import { DepositTab } from "./DepositTab.tsx";
import { sol } from "./money.ts";
import { OperationDetail } from "./OperationDetail.tsx";
import { OperationList } from "./OperationList.tsx";
import { RecoveryCodeForm } from "./RecoveryCodeForm.tsx";
import { WalletUnavailable, type WalletSession } from "./session/types.ts";
import { SignIn } from "./SignIn.tsx";
import { Block, Icon, shortAddress } from "./ui.tsx";
import { WithdrawTab, type WithdrawInput } from "./WithdrawTab.tsx";

type Tab = "deposit" | "withdraw";
type View = { name: "home" } | { name: "list" } | { name: "operation"; id: string } | { name: "recover" };
const TABS = [["deposit", "Deposit"], ["withdraw", "Withdraw"]] as const satisfies readonly (readonly [Tab, string])[];
/** How often the page asks the server again: often while something moves, rarely otherwise. */
const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 10_000;
/** While Privy creates the wallet of a new user. */
const WALLET_POLL_MS = 1_500;
/** After this long without an answer from the sign-in provider, the page says what to check. */
const SLOW_START_MS = 10_000;
const SLOW_START_TEXT = "Sign-in is taking long to start. If this lasts and you run this app, check its Privy settings (App ID, allowed domains).";
const FOOTNOTE = {
  mainnet: "Solana Mainnet. Transfers move real SOL. Sign-in and wallet by Privy.",
  fake: "Fake mode: nothing here touches a network. No SOL moves. The sign-in and the wallet are fakes too.",
} as const;
const NOT_SIGNED_TEXT = "Not signed in your wallet. Nothing was sent. You can sign again.";
const WALLET_UNAVAILABLE_TEXT = "Your wallet is not ready in this browser yet. Nothing was sent. Reload the page, then sign again.";
const SIGN_IN_UNCHECKED_TEXT = "We could not check your sign-in. Trying again...";
/** Privy creates the wallet by itself at sign-in: the page asks for it only after this many polls, then again at the same pace. */
const WALLET_POLLS_BEFORE_ASKING = 4;
const SIGNED_TEXT = "Signed. Your payment is on its way.";

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export function App({ session, environment }: { session: WalletSession; environment: Environment }) {
  /** `undefined`: not loaded yet. `null`: signed out. */
  const [state, setState] = useState<AppState | null | undefined>(undefined);
  /** Signed in, but Privy has not created the wallet yet. */
  const [walletPending, setWalletPending] = useState(false);
  /** The wallet's confirmation screen is open. */
  const [signing, setSigning] = useState(false);
  const [readAtMs, setReadAtMs] = useState(0);
  const [tab, setTab] = useState<Tab>("deposit");
  const [view, setView] = useState<View>({ name: "home" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Recovery Codes of transfers created since the page loaded. Memory only. */
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [acting, setActing] = useState<{ id: string; action: "pay" | "refund" } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  /** One id per click intent: a repeated request (double click, lost answer) opens nothing new. */
  const requestId = useRef(crypto.randomUUID());
  const inFlight = useRef(false);
  // The provider hands a new object on every render: effects read it through this.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const walletPolls = useRef(0);
  /** Signed in, nothing to show yet, and a reason the server gave. */
  const [waitingText, setWaitingText] = useState<string | null>(null);
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    if (session.ready) return setSlowStart(false);
    const timer = setTimeout(() => setSlowStart(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, [session.ready]);

  const show = useCallback((next: AppState | null) => {
    setReadAtMs(Date.now());
    setState(next);
    if (next) {
      setWalletPending(false);
      setWaitingText(null);
      walletPolls.current = 0;
    }
  }, []);
  /** Signed out here and at the provider; nothing of the previous user stays in memory. */
  const leave = useCallback(async () => {
    await sessionRef.current.signOut().catch(() => undefined);
    setCodes({});
    setNotes({});
    setView({ name: "home" });
    setError(null);
    setWalletPending(false);
    setWaitingText(null);
    walletPolls.current = 0;
    show(null);
  }, [show]);
  /**
   * The server refused the token. Only the provider says whether the user is signed out: if it
   * still hands a token, the server could not check it for now, and nobody is signed out for that.
   */
  const refused = useCallback(async () => {
    const token = await sessionRef.current.getAccessToken().catch(() => undefined);
    if (token === null) return leave();
    setWaitingText(SIGN_IN_UNCHECKED_TEXT);
  }, [leave]);
  const refresh = useCallback(
    () => api.state().then(show, (failure: unknown) => {
      if (!(failure instanceof ApiFailure)) return;
      if (failure.signedOut) return refused();
      if (failure.walletNotReady) {
        setWalletPending(true);
        if (++walletPolls.current % WALLET_POLLS_BEFORE_ASKING === 0) void sessionRef.current.ensureWallet().catch(() => undefined);
      } else if (failure.answered) {
        setWaitingText(failure.message); // shown only while nothing else is on screen
      }
      // Anything else: keep what is on screen, the next poll tries again.
    }),
    [show, refused],
  );

  const moving = state?.operations.some(isActive) ?? false;
  const loaded = Boolean(state);
  useEffect(() => {
    setAccessTokenSource(() => sessionRef.current.getAccessToken());
  }, []);
  useEffect(() => {
    if (!session.ready) return;
    if (!session.signedIn) return show(null);
    void refresh();
    const everyMs = !loaded ? WALLET_POLL_MS : moving ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    const timer = setInterval(() => !document.hidden && void refresh(), everyMs);
    return () => clearInterval(timer);
  }, [session.ready, session.signedIn, loaded, moving, refresh, show]);

  /**
   * Hands the wallet the transaction the server built for this operation, then posts what it
   * signed. The server checks it and sends it: this page never sends a transaction.
   */
  async function signPayment(operation: OperationView, walletAddress: string): Promise<string> {
    if (!operation.signRequest) return "";
    setSigning(true);
    try {
      const signed = await sessionRef.current.signTransaction(walletAddress, fromBase64(operation.signRequest.transaction));
      await api.submitSignature(operation.id, toBase64(signed));
      return SIGNED_TEXT;
    } catch (failure) {
      // The server's sentence when it refused; otherwise the wallet did not sign (refused, closed, or failed).
      if (failure instanceof ApiFailure) return failure.message;
      if (failure instanceof WalletUnavailable) return WALLET_UNAVAILABLE_TEXT;
      console.warn("The wallet did not sign:", failure instanceof Error ? failure.message : failure); // for the developer
      return NOT_SIGNED_TEXT;
    } finally {
      setSigning(false);
    }
  }

  /** Runs one request that creates something, once at a time. */
  async function create(run: (id: string) => Promise<Created>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const created = await run(requestId.current);
      requestId.current = crypto.randomUUID();
      const { operation, recoveryCode, notice } = created;
      if (recoveryCode) setCodes((all) => ({ ...all, [operation.id]: recoveryCode }));
      if (notice) setNotes((all) => ({ ...all, [operation.id]: notice }));
      // The operation and its Recovery Code are on screen before the wallet opens.
      await refresh();
      setView({ name: "operation", id: operation.id });
      // A withdrawal: the wallet signs its payment now. Refused or closed: it can be signed later.
      if (state && operation.signRequest) {
        const note = await signPayment(operation, state.account.walletAddress);
        setNotes((all) => ({ ...all, [operation.id]: note }));
        await refresh();
      }
    } catch (failure) {
      // The server answered: nothing was started, the next click is a new request. No answer: the
      // outcome is unknown, so the same id is sent again and the server returns what it did.
      if (failure instanceof ApiFailure && failure.answered) requestId.current = crypto.randomUUID();
      if (failure instanceof ApiFailure && failure.signedOut) void refused();
      setError(failureText(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const deposit = (amountSol: string) => create((id) => api.privateDeposit(amountSol, id));
  const withdraw = ({ isPrivate, ...input }: WithdrawInput) => create((id) => api.withdraw({ ...input, private: isPrivate, requestId: id }));

  /** "Pay now" / "Sign payment" and "Cancel and refund": one at a time, the result is a sentence under the details. */
  async function act(operation: OperationView, action: "pay" | "refund") {
    if (inFlight.current || !state) return;
    inFlight.current = true;
    const { id } = operation;
    setActing({ id, action });
    try {
      // Pay: the server builds the payment (or answers the one still waiting), the wallet signs it.
      const note = action === "refund"
        ? (await api.refund(id)).message
        : await signPayment(operation.signRequest ? operation : (await api.pay(id)).operation, state.account.walletAddress);
      setNotes((all) => ({ ...all, [id]: note }));
    } catch (failure) {
      setNotes((all) => ({ ...all, [id]: failureText(failure) }));
    } finally {
      await refresh();
      inFlight.current = false;
      setActing(null);
    }
  }

  // Move keyboard and screen-reader focus to the title of the view just opened.
  const heading = useRef<HTMLHeadingElement>(null);
  const viewKey = view.name === "operation" ? view.id : view.name;
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) firstView.current = false;
    else heading.current?.focus();
  }, [viewKey]);
  const go = (next: View) => {
    setError(null);
    setView(next);
  };

  const open = state && view.name === "operation" ? state.operations.find((operation) => operation.id === view.id) : undefined;
  const badge = open && statusBadge(open);
  const title = !state ? (session.signedIn ? "Your wallet" : "Sign in") : open ? "Transfer" : view.name === "recover" ? "Recover with a code" : view.name === "list" ? "Your transfers" : null;

  return (
    <>
      <header className="top">
        <span className="wordmark">Invisible <small>SDK example</small></span>
        <span className="row">
          {environment === "fake" && <span className="badge" data-tone="wait">Fake mode</span>}
          {session.signedIn && (
            <button type="button" className="pill account-pill" onClick={leave} title={state ? `Your wallet: ${state.account.walletAddress}` : "Sign out"}>
              {state && <><span className="mono wallet-short">{shortAddress(state.account.walletAddress)}</span> · </>}Sign out
            </button>
          )}
        </span>
      </header>

      <main className="card">
        {title !== null ? (
          <div className="card-head">
            <div className="card-title">
              {state && <button type="button" className="icon-button" aria-label="Back" onClick={() => go({ name: "home" })}><Icon name="back" /></button>}
              <h1 ref={heading} tabIndex={-1}>{title}</h1>
            </div>
            {badge && <span className="badge" data-tone={badge.tone}>{badge.label}</span>}
          </div>
        ) : (
          // Radio buttons: arrow keys and screen readers work without any script.
          <>
            <h1 ref={heading} tabIndex={-1} className="visually-hidden">Deposit and withdraw</h1>
            <div className="segmented tabs" role="radiogroup" aria-label="Deposit or withdraw">
              {TABS.map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="tab" value={value} checked={tab === value} onChange={() => { setError(null); setTab(value); }} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </>
        )}

        {!session.ready || (session.signedIn && !state) ? (
          <p className="empty" role="status">{walletPending ? "Creating your wallet..." : slowStart ? SLOW_START_TEXT : (waitingText ?? "Loading...")}</p>
        ) : !state ? (
          <SignIn error={error} onSignIn={session.signIn} />
        ) : (
          <>
            {/* Both tabs stay mounted so their fields survive a visit to another view. */}
            <div className="stack" hidden={view.name !== "home"}>
              <Block label="Balance">
                {state.balanceLamports === null
                  ? <p className="help balance-unknown">{BALANCE_UNKNOWN_TEXT}</p>
                  : <strong className="balance" data-lamports={state.balanceLamports}>{sol(state.balanceLamports).replace(" SOL", "")} <small>SOL</small></strong>}
              </Block>
              <div hidden={tab !== "deposit"}>
                <DepositTab
                  state={state} busy={busy} error={tab === "deposit" ? error : null}
                  waiting={state.operations.find((operation) => operation.depositRequest !== null)}
                  onCreate={deposit} onOpen={(id) => go({ name: "operation", id })}
                />
              </div>
              <div hidden={tab !== "withdraw"}>
                <WithdrawTab state={state} busy={busy} signing={signing} error={tab === "withdraw" ? error : null} onWithdraw={withdraw} />
              </div>
            </div>
            {open ? (
              <OperationDetail
                key={open.id} operation={open} recoveryCode={codes[open.id]} readAtMs={readAtMs}
                busy={acting?.id === open.id ? acting.action : null} signing={signing} note={notes[open.id] || null}
                onPay={() => act(open, "pay")} onRefund={() => act(open, "refund")}
              />
            ) : view.name === "operation" || view.name === "list" ? (
              <OperationList operations={state.operations} onOpen={(id) => go({ name: "operation", id })} />
            ) : null}
            {view.name === "recover" && <RecoveryCodeForm />}
          </>
        )}
      </main>

      {state && (
        <nav className="links" aria-label="Pages">
          {view.name !== "home" && <button type="button" onClick={() => go({ name: "home" })}>Deposit and withdraw</button>}
          {view.name !== "list" && <button type="button" onClick={() => go({ name: "list" })}>Your transfers</button>}
          {view.name !== "recover" && <button type="button" onClick={() => go({ name: "recover" })}>Recover with a code</button>}
        </nav>
      )}
      <p className="footnote">{FOOTNOTE[environment]}</p>
    </>
  );
}
