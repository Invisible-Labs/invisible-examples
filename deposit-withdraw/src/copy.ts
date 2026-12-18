// Every sentence a user reads about an operation: progress, outcome, status word. Phases, outcomes
// and payment states are never rendered raw.
import type { PayoutWindow } from "@invisible-labs/sdk/transfer";
import type { OperationView } from "../shared/api.ts";
import { lamportsToSolString, sol } from "./money.ts";
import { shortAddress } from "./ui.tsx";

export const localTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** A payout deadline can be days away: "18:30" today, "Tue 18:30" otherwise. */
const localDayAndTime = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? localTime(ms)
    : new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export const NOT_FOLLOWED_TEXT = "We could not check this transfer. Your funds are not affected.";
export const WINDOW_CLOSED_TEXT = "This deposit window has closed. Do not send anything to this address. Start a new deposit.";
export const PAYMENT_SENT_TEXT = "Payment sent, waiting for confirmation.";
// The Private row: one sentence each, no jargon.
export const PRIVATE_DEPOSIT_HELP = "No public link between the wallet you pay from and your wallet here.";
export const PUBLIC_DEPOSIT_HELP = "Off: anyone can see which wallet funded your wallet here.";
export const PRIVATE_WITHDRAW_HELP = "No public link between your wallet here and the address you send to.";
export const PUBLIC_WITHDRAW_HELP = "Off: anyone can see that your wallet here paid this address.";
/** The two short lines under a deposit address. */
export const NETWORK_WARNING_TEXT = "Send only SOL on the Solana network. Anything else may be lost.";
export const PUBLIC_DEPOSIT_RULE_TEXT = "Send SOL from any wallet or exchange. Any amount.";
export const WITHDRAW_WARNING_TEXT = "Check the address. Withdrawals cannot be reversed.";
export const BALANCE_UNKNOWN_TEXT = "Balance unavailable right now.";
/** A private deposit before anything is credited: its request carries no amount. */
export const WAITING_FOR_DEPOSIT_TEXT = "Waiting for a deposit";
/** "Send between 1.5 and 100 SOL": the accepted range of a deposit address, inclusive. */
export const depositRangeText = (minLamports: number, maxLamports: number) => `Send between ${lamportsToSolString(minLamports)} and ${sol(maxLamports)}`;
/** The amount of an operation, or "Waiting for a deposit" while a private deposit is not credited. */
export const amountText = (operation: OperationView) => (operation.amountLamports === null ? WAITING_FOR_DEPOSIT_TEXT : sol(operation.amountLamports));
const TO_SIGN_TEXT = "Waiting for your signature. Nothing leaves your wallet until you sign.";

export const PAYOUT_WINDOW_LABEL: Record<PayoutWindow, string> = { instant: "Instant", "1h": "1 h", "24h": "24 h", "7d": "7 days" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state: ${String(value)}`);
}

export const operationTitle = (operation: OperationView) =>
  operation.kind === "deposit" ? "Private deposit" : operation.private ? "Private withdrawal" : "Withdrawal";

/** Where a refund goes: the wallet that paid the deposit address. */
const payerWallet = (operation: OperationView) => (operation.kind === "deposit" ? "the wallet you paid from" : "your wallet here");

/** The sentence of an operation that has no outcome yet. */
export function progressText(operation: OperationView): string {
  if (!operation.private) return directWithdrawText(operation);
  if (operation.phase === null) return NOT_FOLLOWED_TEXT;
  switch (operation.phase) {
    case "awaiting_deposit":
      return operation.kind === "deposit" ? awaitingDepositText(operation) : awaitingWithdrawPaymentText(operation);
    case "processing":
      if (operation.paidLamports > 0) return `${lamportsToSolString(operation.paidLamports)} of ${amountText(operation)} sent.`;
      if (operation.payoutDeadlineMs === null) return `${receivedText(operation)} It will be sent once matched; this can take a while when activity is low.`;
      return `${receivedText(operation)} Expected by ${localDayAndTime(operation.payoutDeadlineMs)}.`;
    case "refunding":
      return `Refund in progress to ${payerWallet(operation)}.`;
    default:
      return assertNever(operation.phase);
  }
}

/** "Received 2.5 SOL.": the amount credited, once known. */
const receivedText = (operation: OperationView) =>
  operation.receivedLamports === null ? "Payment received." : `Received ${sol(operation.receivedLamports)}.`;

function awaitingDepositText(operation: OperationView): string {
  if (operation.paymentSeen) return PAYMENT_SENT_TEXT;
  if (operation.depositRequest === null) return WINDOW_CLOSED_TEXT;
  const { minLamports, maxLamports } = operation.depositRequest;
  return `Waiting for your payment. ${depositRangeText(minLamports, maxLamports)}.`;
}

/** A private withdraw before its deposit is credited: what the user's wallet did so far. */
function awaitingWithdrawPaymentText(operation: OperationView): string {
  const state = operation.payment?.state ?? null;
  if (state === "signed" || state === "confirmed") return PAYMENT_SENT_TEXT;
  if (state === "to_sign") return operation.signRequest ? TO_SIGN_TEXT : "The payment was not signed in time. Nothing was sent.";
  const nothingSent = state === null ? "The payment has not left your wallet." : state === "failed" ? "The payment from your wallet failed. Nothing was sent." : "The payment did not go through. Nothing was sent.";
  return operation.canPay ? `${nothingSent} You can pay now.` : `${nothingSent} The time to pay this transfer is over.`;
}

function directWithdrawText(operation: OperationView): string {
  const to = shortAddress(operation.destination ?? "");
  const state = operation.payment?.state;
  switch (state) {
    case "to_sign": return TO_SIGN_TEXT;
    case "signed": return "Withdrawal sent, waiting for confirmation.";
    case "confirmed": return `Done. ${amountText(operation)} sent to ${to}.`;
    case "failed": return "This withdrawal failed. Nothing was sent.";
    case "not_sent": return operation.payment?.signature
      ? "This withdrawal did not go through. Check its signature in an explorer before you try again."
      : "This withdrawal was not signed in time. Nothing was sent. Start a new one.";
    case undefined: return NOT_FOLLOWED_TEXT;
    default: return assertNever(state);
  }
}

export function outcomeText(operation: OperationView & { outcome: NonNullable<OperationView["outcome"]> }): string {
  const deposit = operation.kind === "deposit";
  switch (operation.outcome) {
    case "paid": {
      const received = operation.receivedLamports ?? operation.amountLamports;
      const paid = `${deposit ? "Your wallet" : "The recipient"} got ${sol(operation.paidLamports)}`;
      return received === null ? `Done. ${paid}.` : `Done. Received ${sol(received)}. ${paid} after fees.`;
    }
    case "refunded":
      return `Refunded: ${sol(operation.refundedLamports ?? 0)} sent back to ${payerWallet(operation)}.`;
    case "expired":
      return `This ${deposit ? "deposit" : "withdrawal"} expired: no payment in the accepted range arrived in time. ${deposit ? "Nothing was added to your wallet." : "Nothing was sent to the recipient."}`;
    case "failed":
      return "Something went wrong with this transfer. Contact support with its transfer ID.";
    default:
      return assertNever(operation.outcome);
  }
}

export type Badge = { label: string; tone: "wait" | "active" | "good" | "bad" | "quiet" };

/** The short status word shown next to an operation. Always a word, never a colour alone. */
export function statusBadge(operation: OperationView): Badge {
  if (!operation.private) {
    const state = operation.payment?.state;
    switch (state) {
      case "to_sign": return { label: "To sign", tone: "wait" };
      case "signed": return { label: "Sending", tone: "active" };
      case "confirmed": return { label: "Sent", tone: "good" };
      case "failed": return { label: "Failed", tone: "bad" };
      case "not_sent": return { label: "Not sent", tone: "quiet" };
      case undefined: return { label: "Not checked", tone: "quiet" };
      default: return assertNever(state);
    }
  }
  if (operation.outcome !== null) {
    switch (operation.outcome) {
      case "paid": return { label: "Delivered", tone: "good" };
      case "refunded": return { label: "Refunded", tone: "quiet" };
      case "expired": return { label: "Expired", tone: "quiet" };
      case "failed": return { label: "Failed", tone: "bad" };
      default: return assertNever(operation.outcome);
    }
  }
  if (operation.notFollowed || operation.phase === null) return { label: "Not checked", tone: "quiet" };
  switch (operation.phase) {
    case "awaiting_deposit": return { label: "Waiting for payment", tone: "wait" };
    case "processing": return { label: "In progress", tone: "active" };
    case "refunding": return { label: "Refunding", tone: "active" };
    default: return assertNever(operation.phase);
  }
}

/** Still moving: the page checks it often. */
export const isActive = (operation: OperationView) =>
  operation.private ? operation.outcome === null : operation.payment?.state === "signed" || operation.payment?.state === "to_sign";

/** The compact status of an operation, as an exchange shows it: one word, one short line. */
export type CompactStatus = { headline: string; line: string; tone: Badge["tone"] };

/** A private deposit whose address closed before any payment: a new one is needed. */
export const depositWindowClosed = (operation: OperationView) =>
  operation.kind === "deposit" && operation.outcome === null && operation.phase === "awaiting_deposit" && !operation.paymentSeen && operation.depositRequest === null;

/** Over: nothing will change any more, a new one can start. */
export const isFinished = (operation: OperationView) => !isActive(operation) || depositWindowClosed(operation);

export function compactStatus(operation: OperationView): CompactStatus {
  const { tone, label } = statusBadge(operation);
  const deposit = operation.kind === "deposit";
  if (operation.private && operation.outcome === "paid") {
    const gross = operation.receivedLamports ?? operation.amountLamports;
    const fees = gross === null ? "" : ` · fees ${sol(gross - operation.paidLamports)}`;
    return { headline: "Delivered", line: `${sol(operation.paidLamports)} ${deposit ? "received" : "delivered"}${fees}`, tone };
  }
  if (operation.private && operation.outcome === null && !operation.notFollowed && operation.phase === "processing") {
    const received = operation.receivedLamports === null ? "" : `${sol(operation.receivedLamports)} · `;
    const line = operation.paidLamports > 0
      ? `${lamportsToSolString(operation.paidLamports)} of ${amountText(operation)} sent`
      : operation.payoutDeadlineMs !== null ? `${received}expected by ${localDayAndTime(operation.payoutDeadlineMs)}` : `${received}waiting for a match`;
    return { headline: "Payment received", line, tone };
  }
  if (deposit && operation.outcome === null && operation.paymentSeen) return { headline: "Payment detected", line: "Waiting for confirmation.", tone };
  if (depositWindowClosed(operation)) return { headline: "Expired", line: "The address closed before any payment. Do not send to it.", tone: "quiet" };
  const line = operation.outcome !== null ? outcomeText({ ...operation, outcome: operation.outcome }) : operation.notFollowed ? NOT_FOLLOWED_TEXT : progressText(operation);
  return { headline: label, line, tone };
}
