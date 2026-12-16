// One card: connect a wallet, open a private transfer, pay its deposit in one click, follow it.
// The SDK keeps each transfer (and its Recovery Code) in localStorage, so a reload resumes it.
// A deposit can be refunded from this page: a button while the transfer is refundable, and a
// Recovery Code form that needs no stored data.
import { createTransfer, depositWindowRemainingMs, listTransfers, waitForTransfer } from "@invisible-labs/sdk/transfer";
import { useEffect, useRef, useState } from "react";
import { clientPromise, useConnectionStatus } from "./client.ts";
import { createErrorText, LOAD_FAILED_TEXT, NOT_FOLLOWED_BADGE, PAYMENT_UNSURE_TEXT, statusBadge, type Progress } from "./copy.ts";
import { RecoveryCodeForm } from "./RecoveryCodeForm.tsx";
import { refundStoredTransfer, refundWithRecoveryCode } from "./refund.ts";
import { SendForm, type SendInput } from "./SendForm.tsx";
import { TransferList } from "./TransferList.tsx";
import { TransferView, type Row } from "./TransferView.tsx";
import { Icon } from "./ui.tsx";
import { getBrowserUserId, NO_BROWSER_USER_ID_MESSAGE } from "./userId.ts";
import { useWallet } from "./useWallet.ts";
import { buildDeposit, isWalletRejection, sendDeposit } from "./wallet.ts";
import { WalletButton, WalletDialog } from "./WalletDialog.tsx";

type View = { name: "send" } | { name: "transfers" } | { name: "transfer"; id: string } | { name: "recover" };
const NOT_STARTED: Progress = { phase: "awaiting_deposit", receivedLamports: 0, paidLamports: 0, payoutDeadlineMs: null };
const PAY_NOT_PREPARED_TEXT = "We could not reach the Solana network to prepare the payment. Nothing was sent. Try again in a moment.";
const PAY_CANCELLED_TEXT = "Payment cancelled in the wallet. Nothing was sent.";

export function App() {
  const wallet = useWallet();
  const [walletOpen, setWalletOpen] = useState(false);
  const [view, setView] = useState<View>({ name: "send" });
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attested = useConnectionStatus() === "open";
  /** Transfers with a refund or a payment in flight: guards the buttons against a double click. */
  const refunding = useRef(new Set<string>());
  const paying = useRef(new Set<string>());
  const sending = useRef(false);

  const update = (id: string, patch: Partial<Row>) =>
    setRows((all) => (all[id] ? { ...all, [id]: { ...all[id], ...patch } } : all));

  async function watch(id: string) {
    update(id, { notFollowed: false });
    try {
      const result = await waitForTransfer(await clientPromise, id, {
        onUpdate: (u) => update(id, { progress: u, refundable: u.refundable }),
      });
      update(id, { result, refundable: false });
    } catch {
      // No fresh status: do not offer a refund based on an old one.
      update(id, { notFollowed: true, refundable: false });
    }
  }

  // Every stored transfer: terminal ones are listed, active ones resumed and opened.
  useEffect(() => {
    void clientPromise
      .then((client) => listTransfers(client))
      .then((records) => {
        const stored = Object.fromEntries(records.map((r): [string, Row] => [r.transfer.transferId, {
          transfer: r.transfer,
          progress: r.last ?? NOT_STARTED,
          result: r.result,
          refundable: !r.result && Boolean(r.last?.refundable),
        }]));
        setRows((all) => ({ ...stored, ...all })); // a transfer created meanwhile keeps its row
        const active = records.filter((r) => !r.result);
        for (const r of active) void watch(r.transfer.transferId);
        const only = active.length === 1 ? active[0] : undefined;
        if (only) setView({ name: "transfer", id: only.transfer.transferId });
        else if (active.length > 1) setView({ name: "transfers" });
      })
      .catch(() => setError(LOAD_FAILED_TEXT));
  }, []);

  async function send(input: SendInput) {
    // Create only when the payer is ready (each open transfer holds a shared slot), and once.
    if (sending.current || !wallet.connected) return;
    sending.current = true;
    setError(null);
    setBusy(true);
    try {
      // Same ID on every transfer of this browser: its own deposits never pay its own transfers.
      // No ID, no transfer.
      const userId = await getBrowserUserId().catch(() => null);
      if (userId === null) return setError(NO_BROWSER_USER_ID_MESSAGE);
      // No amount: the request carries none. The deposit the user sends sets it.
      const transfer = await createTransfer(await clientPromise, { ...input, userId });
      setRows((all) => ({ ...all, [transfer.transferId]: { transfer, progress: NOT_STARTED, result: null, refundable: false, recoveryCode: transfer.recoveryCode } }));
      setView({ name: "transfer", id: transfer.transferId });
      void watch(transfer.transferId);
    } catch (e) {
      setError(createErrorText(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  /**
   * "Pay with wallet": exactly one System Program transfer of `amountLamports`, the amount the user
   * chose to pay from their wallet. It is only used to build this payment, never sent to
   * createTransfer: the deposit that lands sets the amount of the transfer.
   */
  async function pay(row: Row, amountLamports: number | null) {
    const id = row.transfer.transferId;
    if (!wallet.connected) return setWalletOpen(true);
    if (paying.current.has(id) || row.paidWith || row.payUnsure) return;
    // Outside the range, the deposit would not be credited.
    const { minDepositLamports, maxDepositLamports } = row.transfer;
    if (amountLamports === null || amountLamports < minDepositLamports || amountLamports > maxDepositLamports) return;
    // Recheck right before the wallet opens: a late deposit is not credited.
    if (depositWindowRemainingMs(row.transfer.depositExpiresAtMs) <= 0) return;
    paying.current.add(id);
    update(id, { payBusy: true, payNote: undefined });
    const { wallet: payer, account } = wallet.connected;
    try {
      const transaction = await buildDeposit(account, row.transfer.depositAddress, amountLamports);
      if (transaction === null) return update(id, { payNote: PAY_NOT_PREPARED_TEXT });
      update(id, { paidWith: await sendDeposit(payer, account, transaction) });
    } catch (e) {
      // Only a clear refusal means nothing left. Otherwise the payment may be on its way.
      update(id, isWalletRejection(e) ? { payNote: PAY_CANCELLED_TEXT } : { payNote: PAYMENT_UNSURE_TEXT, payUnsure: true });
    } finally {
      paying.current.delete(id);
      update(id, { payBusy: false });
    }
  }

  /** The refund button. The watcher of this transfer then shows "refunding", then the outcome. */
  async function refund(row: Row) {
    const id = row.transfer.transferId;
    if (refunding.current.has(id)) return;
    refunding.current.add(id);
    update(id, { refundBusy: true, refundNote: undefined });
    const refundNote = await refundStoredTransfer(clientPromise, id);
    refunding.current.delete(id);
    update(id, { refundBusy: false, refundNote });
  }

  const open = view.name === "transfer" ? rows[view.id] : undefined;
  const badge = open && (open.notFollowed && !open.result ? NOT_FOLLOWED_BADGE : statusBadge(open.progress, open.result));
  // Move keyboard and screen-reader focus to the title of the view just opened.
  const heading = useRef<HTMLHeadingElement>(null);
  const viewKey = view.name === "transfer" ? view.id : view.name;
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) firstView.current = false;
    else heading.current?.focus();
  }, [viewKey]);
  const title = view.name === "send" ? "Private transfer" : view.name === "recover" ? "Recover with a code" : open ? "Transfer" : "Your transfers";
  const go = (next: View) => {
    setError(null);
    setView(next);
  };

  return (
    <>
      <header className="top">
        <span className="wordmark">Invisible <small>SDK example</small></span>
        <WalletButton wallet={wallet} onOpen={() => setWalletOpen(true)} />
      </header>

      <main className="card">
        <div className="card-head">
          <div className="card-title">
            {view.name !== "send" && (
              <button type="button" className="icon-button" aria-label="New transfer" onClick={() => go({ name: "send" })}><Icon name="back" /></button>
            )}
            <h1 ref={heading} tabIndex={-1}>{title}</h1>
          </div>
          {badge ? (
            <span className="badge" data-tone={badge.tone}>{badge.label}</span>
          ) : attested ? (
            <span className="badge" data-tone="good">Coordinator attested</span>
          ) : null}
        </div>

        {/* The form stays mounted so its fields survive a visit to another view. */}
        <div hidden={view.name !== "send"}>
          <SendForm walletConnected={wallet.connected !== null} busy={busy} error={view.name === "send" ? error : null} onConnectWallet={() => setWalletOpen(true)} onSend={send} />
        </div>
        {view.name !== "send" && error && <p role="alert" className="error">{error}</p>}
        {open ? (
          <TransferView row={open} walletConnected={wallet.connected !== null} onPay={(amountLamports) => pay(open, amountLamports)} onRefund={() => refund(open)} onCheckAgain={() => watch(open.transfer.transferId)} />
        ) : view.name !== "send" && view.name !== "recover" ? (
          <TransferList rows={Object.values(rows).reverse()} onOpen={(id) => go({ name: "transfer", id })} />
        ) : null}
        {view.name === "recover" && <RecoveryCodeForm onRefund={(recoveryCode) => refundWithRecoveryCode(clientPromise, recoveryCode)} />}
      </main>

      <nav className="links" aria-label="Pages">
        {view.name !== "send" && <button type="button" onClick={() => go({ name: "send" })}>New transfer</button>}
        {view.name !== "transfers" && <button type="button" onClick={() => go({ name: "transfers" })}>Your transfers</button>}
        {view.name !== "recover" && <button type="button" onClick={() => go({ name: "recover" })}>Recover with a code</button>}
      </nav>
      <p className="footnote">Solana Mainnet. Transfers move real SOL.</p>

      <WalletDialog wallet={wallet} open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
