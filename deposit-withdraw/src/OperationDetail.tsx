// One deposit or withdrawal, from payment to outcome: what to pay (private deposit), the Recovery
// Code (once), where it stands, "Sign payment" while a withdraw payment waits for the wallet,
// "Pay now" when none left, and "Cancel and refund" while the transfer is refundable.
import { useState } from "react";
import type { OperationView } from "../shared/api.ts";
import { amountText, NOT_FOLLOWED_TEXT, operationTitle, outcomeText, PAYOUT_WINDOW_LABEL, progressText } from "./copy.ts";
import { DepositRequest } from "./DepositRequest.tsx";
import { sol } from "./money.ts";
import { RecoveryCode } from "./RecoveryCode.tsx";
import { CopyButton, ExplorerLink, shortAddress } from "./ui.tsx";

const STEPS = ["Payment", "Matching", "Delivery"] as const;

/** How many steps are done: the happy path of a private transfer only. Anything else shows a sentence. */
function stepsDone(operation: OperationView): number | null {
  if (!operation.private || operation.notFollowed) return null;
  if (operation.outcome !== null) return operation.outcome === "paid" ? STEPS.length : null;
  if (operation.phase === "awaiting_deposit") return 0;
  // Matched once a payout deadline is known or a first part was sent.
  if (operation.phase === "processing") return operation.paidLamports > 0 || operation.payoutDeadlineMs !== null ? 2 : 1;
  return null;
}

/** Every transaction of this operation the server knows, to open in an explorer. */
function transactionLinks(operation: OperationView): { signature: string; label: string }[] {
  const links: { signature: string; label: string }[] = [];
  if (operation.payment?.signature) links.push({ signature: operation.payment.signature, label: operation.private ? "Your payment on Solscan" : "Transaction on Solscan" });
  const many = operation.payoutSignatures.length > 1;
  operation.payoutSignatures.forEach((signature, index) => links.push({ signature, label: many ? `Delivery ${index + 1} on Solscan` : "Delivery on Solscan" }));
  if (operation.refundSignature) links.push({ signature: operation.refundSignature, label: "Refund on Solscan" });
  return links;
}

/** The transactions of an operation, each opened in an explorer. Nothing while there is none. */
export function TransactionLinks({ operation }: { operation: OperationView }) {
  const transactions = transactionLinks(operation);
  if (transactions.length === 0) return null;
  return (
    <ul className="tx-links" aria-label="Transactions">
      {transactions.map(({ signature, label }) => <li key={signature}><ExplorerLink signature={signature} label={label} /></li>)}
    </ul>
  );
}

type Props = {
  operation: OperationView;
  /** Only right after creation, in memory. */
  recoveryCode: string | undefined;
  /** When the state was read: the deposit window counts down from there. */
  readAtMs: number;
  busy: "pay" | "refund" | null;
  /** The wallet's confirmation screen is open. */
  signing: boolean;
  note: string | null;
  onPay: () => void;
  onRefund: () => void;
};

export function OperationDetail({ operation, recoveryCode, readAtMs, busy, signing, note, onPay, onRefund }: Props) {
  const request = operation.depositRequest;
  // Fixed at the first render: later polls would move the time by their own delay.
  const [sendBeforeMs] = useState(() => (request ? readAtMs + request.remainingMs : 0));
  const done = stepsDone(operation);
  const open = operation.outcome === null;
  const payingDeposit = request !== null && sendBeforeMs > Date.now();
  const recovery = recoveryCode && open && (
    <RecoveryCode
      transferId={operation.id} code={recoveryCode}
      summary={operation.amountLamports === null ? operationTitle(operation).toLowerCase() : `${operationTitle(operation).toLowerCase()} of ${sol(operation.amountLamports)}`}
      refundTo={operation.kind === "deposit" ? "the wallet you paid from" : "your wallet here"}
    />
  );
  return (
    <article className="stack" data-operation-id={operation.id}>
      {payingDeposit ? (
        // While the deposit is awaited, the request says everything. The wallet address is not shown.
        <DepositRequest address={request.address} minLamports={request.minLamports} maxLamports={request.maxLamports} sendBeforeMs={sendBeforeMs}>
          {recovery}
        </DepositRequest>
      ) : (
        <>
          <div className="status-panel">
            <span className="status-amount">{amountText(operation)}</span>
            {done !== null && (
              <ol className="steps">
                {STEPS.map((step, index) => (
                  <li key={step} data-state={index < done ? "done" : index === done ? "current" : "todo"} aria-current={index === done ? "step" : undefined}>
                    <span>{index < done && <span aria-hidden="true">{"✓ "}</span>}{step}{index < done && <span className="visually-hidden"> (done)</span>}</span>
                  </li>
                ))}
              </ol>
            )}
            {operation.outcome !== null ? (
              <p className="outcome" data-outcome={operation.outcome}>{outcomeText({ ...operation, outcome: operation.outcome })}</p>
            ) : (
              <p className="phase" role="status">{operation.notFollowed ? NOT_FOLLOWED_TEXT : progressText(operation)}</p>
            )}
          </div>
          <TransactionLinks operation={operation} />
          {recovery}
          <details className="more">
            <summary>Details</summary>
            <dl className="details">
              <div><dt>Type</dt><dd>{operationTitle(operation)}</dd></div>
              {/* A private deposit: the amount received, once credited. A withdrawal: the amount chosen. */}
              <div><dt>{operation.kind === "deposit" ? "Received" : "Amount"}</dt><dd>{amountText(operation)}</dd></div>
              {operation.outcome === "paid" && <div><dt>Paid out</dt><dd>{sol(operation.paidLamports)}</dd></div>}
              {operation.destination && <div><dt>To</dt><dd className="mono" title={operation.destination}>{shortAddress(operation.destination)}</dd></div>}
              {operation.payoutWindow && <div><dt>Payout window</dt><dd>{PAYOUT_WINDOW_LABEL[operation.payoutWindow]}</dd></div>}
              {operation.private && <div><dt>Transfer ID</dt><dd><CopyButton text={operation.id} /></dd></div>}
            </dl>
          </details>
        </>
      )}

      {note && <p role="status" className="refund-note">{note}</p>}
      {(operation.canPay || operation.signRequest) && (
        <button type="button" className="action pay-now" disabled={busy !== null || signing} onClick={onPay}>
          {signing ? "Confirm in your wallet..." : busy === "pay" ? "Preparing..." : operation.signRequest ? "Sign payment" : "Pay now"}
        </button>
      )}
      {open && operation.refundable && (
        <button type="button" className="action secondary refund" disabled={busy !== null} onClick={onRefund}>
          {busy === "refund" ? "Requesting refund..." : "Cancel and refund"}
        </button>
      )}
    </article>
  );
}
