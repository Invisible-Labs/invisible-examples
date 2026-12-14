// One card: a demo account with its own wallet, a Deposit tab and a Withdraw tab, each with a
// Private toggle. Everything that touches money or the Invisible SDK happens on the server
// (server/operations.ts); this page asks, then shows what the server reports.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppState, Created } from "../shared/api.ts";
import { api, ApiFailure, failureText } from "./api.ts";
import { BALANCE_UNKNOWN_TEXT, isActive, statusBadge } from "./copy.ts";
import { DepositTab } from "./DepositTab.tsx";
import { sol } from "./money.ts";
import { OperationDetail } from "./OperationDetail.tsx";
import { OperationList } from "./OperationList.tsx";
import { RecoveryCodeForm } from "./RecoveryCodeForm.tsx";
import { SignIn } from "./SignIn.tsx";
import { Block, Icon } from "./ui.tsx";
import { WithdrawTab, type WithdrawInput } from "./WithdrawTab.tsx";

type Tab = "deposit" | "withdraw";
type View = { name: "home" } | { name: "list" } | { name: "operation"; id: string } | { name: "recover" };
const TABS = [["deposit", "Deposit"], ["withdraw", "Withdraw"]] as const satisfies readonly (readonly [Tab, string])[];
/** How often the page asks the server again: often while something moves, rarely otherwise. */
const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 10_000;
const FOOTNOTE = {
  mainnet: "Solana Mainnet. Transfers move real SOL.",
  fake: "Fake mode: nothing here touches a network. No SOL moves.",
} as const;

export function App() {
  /** `undefined`: not loaded yet. `null`: signed out. */
  const [state, setState] = useState<AppState | null | undefined>(undefined);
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

  const show = useCallback((next: AppState | null) => {
    setReadAtMs(Date.now());
    setState(next);
  }, []);
  const refresh = useCallback(
    () => api.state().then(show, (failure: unknown) => {
      if (failure instanceof ApiFailure && failure.signedOut) show(null);
      // Anything else: keep what is on screen, the next poll tries again.
    }),
    [show],
  );

  const moving = state?.operations.some(isActive) ?? false;
  const signedIn = Boolean(state);
  useEffect(() => {
    if (state === undefined) void refresh();
    if (!signedIn) return;
    const timer = setInterval(() => !document.hidden && void refresh(), moving ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [state === undefined, signedIn, moving, refresh]);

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
      await refresh();
      setView({ name: "operation", id: operation.id });
    } catch (failure) {
      // The server answered: nothing was started, the next click is a new request. No answer: the
      // outcome is unknown, so the same id is sent again and the server returns what it did.
      if (failure instanceof ApiFailure && failure.answered) requestId.current = crypto.randomUUID();
      if (failure instanceof ApiFailure && failure.signedOut) show(null);
      setError(failureText(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const deposit = (amountSol: string) => create((id) => api.privateDeposit(amountSol, id));
  const withdraw = ({ isPrivate, ...input }: WithdrawInput) => create((id) => api.withdraw({ ...input, private: isPrivate, requestId: id }));

  /** "Pay now" and "Cancel and refund": one at a time, the result is a sentence under the details. */
  async function act(id: string, action: "pay" | "refund") {
    if (inFlight.current) return;
    inFlight.current = true;
    setActing({ id, action });
    try {
      const note = action === "pay" ? (await api.pay(id), "") : (await api.refund(id)).message;
      setNotes((all) => ({ ...all, [id]: note }));
    } catch (failure) {
      setNotes((all) => ({ ...all, [id]: failureText(failure) }));
    } finally {
      await refresh();
      inFlight.current = false;
      setActing(null);
    }
  }

  async function signIn(name: string) {
    setError(null);
    setBusy(true);
    try {
      show(await api.signIn(name));
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  async function signOut() {
    await api.signOut().catch(() => undefined);
    // Nothing of the previous account stays in memory, Recovery Codes included.
    setCodes({});
    setNotes({});
    setView({ name: "home" });
    show(null);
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
  const title = !state ? "Sign in" : open ? "Transfer" : view.name === "recover" ? "Recover with a code" : view.name === "list" ? "Your transfers" : null;

  return (
    <>
      <header className="top">
        <span className="wordmark">Invisible <small>SDK example</small></span>
        {state && (
          <span className="row">
            {state.environment === "fake" && <span className="badge" data-tone="wait">Fake mode</span>}
            <button type="button" className="pill account-pill" onClick={signOut} title="Sign out">{state.account.name} · Sign out</button>
          </span>
        )}
      </header>

      <main className="card">
        {title !== null ? (
          <div className="card-head">
            <div className="card-title">
              {state && <button type="button" className="icon-button" aria-label="Back" onClick={() => go({ name: "home" })}><Icon name="back" /></button>}
              <h1 ref={heading} tabIndex={-1}>{title}</h1>
            </div>
            {badge ? <span className="badge" data-tone={badge.tone}>{badge.label}</span> : !state ? <span className="badge" data-tone="wait">Demo</span> : null}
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

        {state === undefined ? (
          <p className="empty">Loading...</p>
        ) : state === null ? (
          <SignIn busy={busy} error={error} onSignIn={signIn} />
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
                <WithdrawTab state={state} busy={busy} error={tab === "withdraw" ? error : null} onWithdraw={withdraw} />
              </div>
            </div>
            {open ? (
              <OperationDetail
                key={open.id} operation={open} recoveryCode={codes[open.id]} readAtMs={readAtMs}
                busy={acting?.id === open.id ? acting.action : null} note={notes[open.id] || null}
                onPay={() => act(open.id, "pay")} onRefund={() => act(open.id, "refund")}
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
      <p className="footnote">{state && `${FOOTNOTE[state.environment]} `}Demo sign-in and demo wallet: see the README.</p>
    </>
  );
}
