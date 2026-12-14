// One page: connect a wallet, open a private transfer, pay its deposit in one click, follow it.
// The SDK keeps each transfer (and its Recovery Code) in localStorage, so a reload resumes it.
// A deposit can be refunded from this page: a button while the transfer is refundable, and a
// Recovery Code form that needs no stored data.
import { normalizeError } from "@invisible-labs/sdk";
import {
  connect,
  createTransfer,
  listTransfers,
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  waitForTransfer,
  type PayoutWindow,
  type TransferRecord,
  type TransferResult,
} from "@invisible-labs/sdk/transfer";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { DepositRequest } from "./DepositRequest.tsx";
import { RecoveryCode } from "./RecoveryCode.tsx";
import { RecoveryCodeForm } from "./RecoveryCodeForm.tsx";
import { refundStoredTransfer, refundWithRecoveryCode } from "./refund.ts";
import { lamportsToSolString, solToLamports } from "./solanaPay.ts";
import { getBrowserUserId, NO_BROWSER_USER_ID_MESSAGE } from "./userId.ts";
import { connectWallet, paySol, solanaWallets } from "./wallet.ts";

const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
/** Names this app in the hash of the browser user ID. Never change it: earlier deposits would no longer be excluded. */
const APP_NAMESPACE = "web-app.invisible-examples";
const REFUNDING_TEXT = "Refund in progress to the wallet you paid from.";
// Persistence is off by default; turn it on to resume transfers after a reload.
// No socket opens before the first call.
const clientPromise = connect({ network: "mainnet", appNamespace: APP_NAMESPACE, clientPersistence: true });

type Row = {
  transfer: TransferRecord["transfer"];
  phase: string;
  result: TransferResult | null;
  /** From the last update: a refund can be requested now. Drives the refund button. */
  refundable: boolean;
  refundBusy?: boolean;
  refundNote?: string;
  paidWith?: string;
  /** Only right after creation: records never return it, so it is not shown again after a reload. */
  recoveryCode?: string;
};

const sol = (lamports: number) => `${lamportsToSolString(lamports)} SOL`;
const OUTCOME_TEXT: Record<TransferResult["outcome"], string> = {
  paid: "Paid to the destination",
  refunded: "Refunded to the sending wallet",
  expired: "Expired: no exact deposit arrived in time. A deposit of another amount, or a late one, is not credited.",
  failed: "Failed: contact support with the transfer id",
};

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [wallet, setWallet] = useState<{ wallet: Wallet; account: WalletAccount } | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Transfers with a refund request in flight: guards the button against a double click. */
  const refunding = useRef(new Set<string>());

  const update = (id: string, patch: Partial<Row>) =>
    setRows((all) => (all[id] ? { ...all, [id]: { ...all[id], ...patch } } : all));

  async function watch(id: string) {
    const client = await clientPromise;
    try {
      const result = await waitForTransfer(client, id, {
        onUpdate: (u) => update(id, { phase: u.phase, refundable: u.refundable }),
      });
      update(id, { result, refundable: false });
    } catch (e) {
      // No fresh status: do not offer a refund based on an old one.
      update(id, { phase: `not followed: ${normalizeError(e)} (reload to retry)`, refundable: false });
    }
  }

  // Wallets, then every stored transfer: terminal ones are shown, active ones resumed.
  useEffect(() => solanaWallets(setWallets), []);
  useEffect(() => {
    void clientPromise
      .then((client) => listTransfers(client))
      .then((records) => {
        setRows(Object.fromEntries(records.map((r) => [r.transfer.transferId, {
          transfer: r.transfer,
          phase: r.last?.phase ?? "awaiting_deposit",
          result: r.result,
          refundable: !r.result && Boolean(r.last?.refundable),
        }])));
        for (const r of records) if (!r.result) void watch(r.transfer.transferId);
      })
      .catch((e) => setError(normalizeError(e)));
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountLamports = solToLamports(String(form.get("amount")));
    if (amountLamports === null || amountLamports < MIN_ENTRY_AMOUNT_LAMPORTS || amountLamports > MAX_ENTRY_AMOUNT_LAMPORTS) {
      return setError(`Amount must be ${sol(MIN_ENTRY_AMOUNT_LAMPORTS)} to ${sol(MAX_ENTRY_AMOUNT_LAMPORTS)}.`);
    }
    setError(null);
    setBusy(true);
    try {
      // Same ID on every transfer of this browser: its own deposits never pay its own transfers.
      // No ID, no transfer.
      const userId = await getBrowserUserId().catch(() => null);
      if (userId === null) return setError(NO_BROWSER_USER_ID_MESSAGE);
      const transfer = await createTransfer(await clientPromise, {
        amountLamports,
        destination: String(form.get("destination")).trim(),
        payoutWindow: form.get("window") as PayoutWindow,
        userId,
      });
      setRows((all) => ({ ...all, [transfer.transferId]: { transfer, phase: "awaiting_deposit", result: null, refundable: false, recoveryCode: transfer.recoveryCode } }));
      void watch(transfer.transferId);
    } catch (e) {
      setError(normalizeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function pay(row: Row) {
    if (!wallet) return setError("Connect a wallet first.");
    try {
      const signature = await paySol(wallet.wallet, wallet.account, row.transfer.depositAddress, row.transfer.amountLamports);
      update(row.transfer.transferId, { paidWith: signature });
    } catch (e) {
      setError(normalizeError(e));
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

  return (
    <main>
      <h1>Private SOL transfer</h1>
      <p className="muted">Invisible SDK example, Solana Mainnet. Real SOL: transfers move real funds ({sol(MIN_ENTRY_AMOUNT_LAMPORTS)} minimum).</p>

      <section>
        {wallet ? (
          <p>Wallet: {wallet.wallet.name} <code>{wallet.account.address}</code></p>
        ) : wallets.length === 0 ? (
          <p className="muted">No Solana wallet found. Install one that supports Wallet Standard.</p>
        ) : (
          wallets.map((w) => (
            <button key={w.name} onClick={() => connectWallet(w).then((account) => setWallet({ wallet: w, account }), (e) => setError(normalizeError(e)))}>
              Connect {w.name}
            </button>
          ))
        )}
      </section>

      <form onSubmit={onSubmit}>
        <label>Amount (SOL) <input name="amount" type="number" step="any" defaultValue="1.5" required /></label>
        <label>Destination <input name="destination" placeholder="Solana address" required /></label>
        <label>Payout window
          <select name="window">{PAYOUT_WINDOWS.map((w) => <option key={w}>{w}</option>)}</select>
        </label>
        <button disabled={busy}>{busy ? "Opening..." : "Send privately"}</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}

      {Object.values(rows).reverse().map((row) => (
        <article key={row.transfer.transferId} data-transfer-id={row.transfer.transferId}>
          <p>Transfer <code>{row.transfer.transferId}</code> · {row.transfer.payoutWindow}</p>
          {row.recoveryCode && !row.result && (
            <RecoveryCode transferId={row.transfer.transferId} code={row.recoveryCode} amount={lamportsToSolString(row.transfer.amountLamports)} destination={row.transfer.destination} />
          )}
          {row.result ? (
            <p className="outcome" data-outcome={row.result.outcome}>{OUTCOME_TEXT[row.result.outcome]}</p>
          ) : row.phase === "awaiting_deposit" ? (
            <DepositRequest transfer={row.transfer} paidWith={row.paidWith} onPay={() => pay(row)} />
          ) : row.phase === "refunding" ? (
            <p className="phase">{REFUNDING_TEXT}</p>
          ) : (
            <p className="phase">Status: {row.phase}</p>
          )}
          {!row.result && row.refundable && (
            <button type="button" className="refund" disabled={row.refundBusy} onClick={() => refund(row)}>
              {row.refundBusy ? "Requesting refund..." : "Cancel and refund"}
            </button>
          )}
          {row.refundNote && !row.result && <p role="status" className="refund-note">{row.refundNote}</p>}
        </article>
      ))}

      <RecoveryCodeForm onRefund={(recoveryCode) => refundWithRecoveryCode(clientPromise, recoveryCode)} />
    </main>
  );
}
