// Every sentence a user reads about a transfer: progress, outcome, creation errors. Phases,
// outcomes and errors are never rendered raw (they carry codes and lamports).
import { AttestationError, CommandError, PolicyValidationError, TransportError } from "@invisible-labs/sdk";
import {
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  type PayoutWindow,
  type TransferResult,
  type TransferUpdate,
} from "@invisible-labs/sdk/transfer";
import { REFUND_TEXT } from "./refund.ts";
import { lamportsToSolString } from "./solanaPay.ts";

export const sol = (lamports: number) => `${lamportsToSolString(lamports)} SOL`;
export const localTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** A payout deadline can be days away: "18:30" today, "Tue 18:30" otherwise. */
const localDayAndTime = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? localTime(ms)
    : new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export const AMOUNT_RANGE_TEXT = `From ${lamportsToSolString(MIN_ENTRY_AMOUNT_LAMPORTS)} to ${sol(MAX_ENTRY_AMOUNT_LAMPORTS)}`;
export const NOT_FOLLOWED_BADGE: Badge = { label: "Not checked", tone: "quiet" };
export const NOT_FOLLOWED_TEXT = "We could not check this transfer. Your funds are not affected.";
export const LOAD_FAILED_TEXT = "We could not load your transfers. Reload the page to try again.";
export const WINDOW_CLOSED_TEXT = "This deposit window has closed. Do not send anything to this address. Start a new transfer.";
export const PAYMENT_SENT_TEXT = "Payment sent, waiting for confirmation.";
// Any wallet error other than a clear refusal may mean the payment left: never invite a blind retry.
export const PAYMENT_UNSURE_TEXT = "The wallet did not confirm the payment. Check your wallet activity before paying again: a second payment is not credited.";

export const PAYOUT_WINDOW_LABEL: Record<PayoutWindow, string> = { instant: "Instant", "1h": "1 h", "24h": "24 h", "7d": "7 days" };
export const PAYOUT_WINDOW_HELP: Record<PayoutWindow, string> = {
  instant: "Sent as soon as it is matched. It may arrive in 2 or 3 parts.",
  "1h": "Sent at a random time within 1 hour of being matched.",
  "24h": "Sent at a random time within 24 hours of being matched.",
  "7d": "Sent at a random time within 7 days of being matched.",
};

function assertNever(value: never): never {
  throw new Error(`Unhandled transfer state: ${String(value)}`);
}

export type Progress = Pick<TransferUpdate, "phase" | "paidLamports" | "payoutDeadlineMs">;

export function progressText(progress: Progress, amountLamports: number): string {
  switch (progress.phase) {
    case "awaiting_deposit":
      return `Waiting for your payment of exactly ${sol(amountLamports)}.`;
    case "processing":
      if (progress.paidLamports > 0) return `${lamportsToSolString(progress.paidLamports)} of ${sol(amountLamports)} sent.`;
      if (progress.payoutDeadlineMs === null) return "Payment received. It will be sent once matched; this can take a while when activity is low.";
      return `Payment received. Expected by ${localDayAndTime(progress.payoutDeadlineMs)}.`;
    case "refunding":
      return "Refund in progress to the wallet you paid from.";
    default:
      return assertNever(progress.phase);
  }
}

export function outcomeText(result: TransferResult, amountLamports: number): string {
  switch (result.outcome) {
    case "paid":
      return `Done. The recipient received ${sol(result.paidLamports)}. Fees are taken from the amount sent.`;
    case "refunded":
      return `Refunded: ${sol(result.refundedLamports)} sent back to the wallet you paid from.`;
    case "expired":
      return `This transfer expired: no payment of exactly ${sol(amountLamports)} arrived in time. Nothing was sent to the recipient.`;
    case "failed":
      return "Something went wrong with this transfer. Contact support with its transfer ID.";
    default:
      return assertNever(result);
  }
}

export type Badge = { label: string; tone: "wait" | "active" | "good" | "bad" | "quiet" };

/** The short status word shown next to a transfer. Always a word, never a colour alone. */
export function statusBadge(progress: Progress, result: TransferResult | null): Badge {
  if (result) {
    switch (result.outcome) {
      case "paid": return { label: "Delivered", tone: "good" };
      case "refunded": return { label: "Refunded", tone: "quiet" };
      case "expired": return { label: "Expired", tone: "quiet" };
      case "failed": return { label: "Failed", tone: "bad" };
      default: return assertNever(result);
    }
  }
  switch (progress.phase) {
    case "awaiting_deposit": return { label: "Waiting for payment", tone: "wait" };
    case "processing": return { label: "In progress", tone: "active" };
    case "refunding": return { label: "Refunding", tone: "active" };
    default: return assertNever(progress.phase);
  }
}

/** A failed `createTransfer`: nothing was started in any of these cases. */
export function createErrorText(error: unknown): string {
  if (error instanceof PolicyValidationError && error.code === "INVALID_AMOUNT") return `Amount must be ${lamportsToSolString(MIN_ENTRY_AMOUNT_LAMPORTS)} to ${sol(MAX_ENTRY_AMOUNT_LAMPORTS)}.`;
  if (error instanceof PolicyValidationError && error.code === "INVALID_DESTINATION_ADDRESS") return "This is not a valid Solana address.";
  if (error instanceof CommandError && error.code === "REJECTED_RESOURCE_CAP") return "Too many transfers are waiting right now. Please try again in a few minutes.";
  if (error instanceof CommandError && error.code === "RETRYABLE_BUSY") return "The service is busy or paused. Nothing was started. Try again later.";
  if (error instanceof AttestationError) return "We could not verify the service. Nothing was sent.";
  if (error instanceof TransportError) return "We could not open a secure connection. Please try again later.";
  return REFUND_TEXT.generic;
}
