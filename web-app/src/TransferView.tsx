// One transfer, from deposit to outcome: Recovery Code (once), what to pay, where it stands, and
// "Cancel and refund" while the last update says it is refundable.
import type { TransferRecord, TransferResult } from "@invisible-labs/sdk/transfer";
import { NOT_FOLLOWED_TEXT, outcomeText, PAYOUT_WINDOW_LABEL, progressText, sol, type Progress } from "./copy.ts";
import { DepositRequest } from "./DepositRequest.tsx";
import { RecoveryCode } from "./RecoveryCode.tsx";
import { lamportsToSolString } from "./solanaPay.ts";
import { Block, CopyButton, shortAddress } from "./ui.tsx";

export type Row = {
  transfer: TransferRecord["transfer"];
  progress: Progress;
  result: TransferResult | null;
  /** From the last update: a refund can be requested now. Drives the refund button. */
  refundable: boolean;
  refundBusy?: boolean;
  refundNote?: string;
  /** The status could not be read: nothing is claimed, the user can check again. */
  notFollowed?: boolean;
  paidWith?: string;
  payBusy?: boolean;
  payUnsure?: boolean;
  payNote?: string;
  /** Only right after creation: records never return it, so it is not shown again after a reload. */
  recoveryCode?: string;
};

const STEPS = ["Payment", "Matching", "Delivery"] as const;

/** How many steps are done: the happy path only. Refunds and failures show a sentence instead. */
function stepsDone(row: Row): number | null {
  if (row.result) return row.result.outcome === "paid" ? STEPS.length : null;
  if (row.notFollowed) return null;
  if (row.progress.phase === "awaiting_deposit") return 0;
  // Matched once a payout deadline is known or a first part was sent.
  if (row.progress.phase === "processing") return row.progress.paidLamports > 0 || row.progress.payoutDeadlineMs !== null ? 2 : 1;
  return null;
}

type Props = { row: Row; walletConnected: boolean; onPay: () => void; onRefund: () => void; onCheckAgain: () => void };

export function TransferView({ row, walletConnected, onPay, onRefund, onCheckAgain }: Props) {
  const { transfer, progress, result } = row;
  const done = stepsDone(row);
  const awaiting = !result && !row.notFollowed && progress.phase === "awaiting_deposit";
  return (
    <article className="stack" data-transfer-id={transfer.transferId}>
      {row.recoveryCode && !result && (
        <RecoveryCode transferId={transfer.transferId} code={row.recoveryCode} amount={lamportsToSolString(transfer.amountLamports)} destination={transfer.destination} />
      )}

      <Block>
        {done !== null && (
          <ol className="steps">
            {STEPS.map((step, index) => (
              <li key={step} data-state={index < done ? "done" : index === done ? "current" : "todo"} aria-current={index === done ? "step" : undefined}>
                <span>{index < done && <span aria-hidden="true">{"\u2713 "}</span>}{step}{index < done && <span className="visually-hidden"> (done)</span>}</span>
              </li>
            ))}
          </ol>
        )}
        {result ? (
          <p className="outcome" data-outcome={result.outcome}>{outcomeText(result, transfer.amountLamports)}</p>
        ) : row.notFollowed ? (
          <>
            <p className="phase">{NOT_FOLLOWED_TEXT}</p>
            <div className="row"><button type="button" className="pill" onClick={onCheckAgain}>Check again</button></div>
          </>
        ) : awaiting ? null /* the deposit request below says what to pay */ : (
          <p className="phase" role="status">{progressText(progress, transfer.amountLamports)}</p>
        )}
      </Block>

      {awaiting && (
        <DepositRequest transfer={transfer} paidWith={row.paidWith} payBusy={row.payBusy} payUnsure={row.payUnsure} walletConnected={walletConnected} onPay={onPay} />
      )}
      {row.payNote && awaiting && !row.paidWith && <p role="alert" className="error">{row.payNote}</p>}

      {/* While the deposit is awaited, the request above already shows what matters. */}
      {!awaiting && <Block>
        <dl className="details">
          <div><dt>Amount</dt><dd>{sol(transfer.amountLamports)}</dd></div>
          <div><dt>To</dt><dd className="mono" title={transfer.destination}>{shortAddress(transfer.destination)}</dd></div>
          <div><dt>Payout window</dt><dd>{PAYOUT_WINDOW_LABEL[transfer.payoutWindow]}</dd></div>
          <div><dt>Transfer ID</dt><dd><CopyButton text={transfer.transferId} label="Copy" /></dd></div>
        </dl>
      </Block>}

      {row.refundNote && !result && <p role="status" className="refund-note">{row.refundNote}</p>}
      {!result && row.refundable && (
        <button type="button" className="action secondary refund" disabled={row.refundBusy} onClick={onRefund}>
          {row.refundBusy ? "Requesting refund..." : "Cancel and refund"}
        </button>
      )}
    </article>
  );
}
