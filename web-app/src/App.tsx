// One page: connect a wallet, open a private transfer, pay its deposit in one click, follow it.
// The SDK keeps each transfer (and its Recovery Code) in localStorage, so a reload resumes it.
import { normalizeError } from "@invisible-labs/sdk";
import {
  connect,
  createTransfer,
  listTransfers,
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  waitForTransfer,
  type Network,
  type PayoutWindow,
  type TransferRecord,
  type TransferResult,
} from "@invisible-labs/sdk/transfer";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { useEffect, useState, type FormEvent } from "react";
import { DepositRequest } from "./DepositRequest.tsx";
import { RecoveryCode } from "./RecoveryCode.tsx";
import { lamportsToSolString, solToLamports } from "./solanaPay.ts";
import { connectWallet, paySol, solanaWallets } from "./wallet.ts";

const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
const network = (import.meta.env.VITE_INVISIBLE_NETWORK || "mainnet") as Network;
// Persistence is off by default; turn it on to resume transfers after a reload.
const clientPromise = connect({ network, clientPersistence: true }); // no socket opens before the first call

type Row = {
  transfer: TransferRecord["transfer"];
  phase: string;
  result: TransferResult | null;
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

  const update = (id: string, patch: Partial<Row>) =>
    setRows((all) => (all[id] ? { ...all, [id]: { ...all[id], ...patch } } : all));

  async function watch(id: string) {
    const client = await clientPromise;
    try {
      const result = await waitForTransfer(client, id, {
        onUpdate: (u) => update(id, { phase: u.phase }),
      });
      update(id, { result });
    } catch (e) {
      update(id, { phase: `not followed: ${normalizeError(e)} (reload to retry)` });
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
      const transfer = await createTransfer(await clientPromise, {
        amountLamports,
        destination: String(form.get("destination")).trim(),
        payoutWindow: form.get("window") as PayoutWindow,
      });
      setRows((all) => ({ ...all, [transfer.transferId]: { transfer, phase: "awaiting_deposit", result: null, recoveryCode: transfer.recoveryCode } }));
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

  return (
    <main>
      <h1>Private SOL transfer</h1>
      <p className="muted">Invisible SDK example, {network}.{network === "mainnet" && " Real SOL: transfers move real funds (1.5 SOL minimum)."}</p>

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
          ) : (
            <p className="phase">Status: {row.phase}</p>
          )}
        </article>
      ))}
    </main>
  );
}
