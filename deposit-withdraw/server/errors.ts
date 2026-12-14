// Every refusal the browser can receive: an HTTP status, a stable code for the page, and a plain
// sentence for the user. SDK and RPC errors are mapped here and never forwarded raw: they carry
// codes, lamports and can repeat the user's input.
import { AttestationError, CommandError, isInvisibleError, PolicyValidationError, TransportError } from "@invisible-labs/sdk";
import { RpcError } from "./solanaRpc.ts";

const STATUS = { badRequest: 400, unauthorized: 401, forbidden: 403, notFound: 404, conflict: 409, tooLarge: 413, unavailable: 503 } as const;

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, sentence: string) {
    super(sentence);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}

const refusal = (status: number, code: string, sentence: string) => () => new AppError(status, code, sentence);

export const refuse = {
  signedOut: refusal(STATUS.unauthorized, "signed_out", "Please sign in again."),
  forbidden: refusal(STATUS.forbidden, "forbidden", "This request was refused. Reload the page and try again."),
  badRequest: refusal(STATUS.badRequest, "bad_request", "Something went wrong. Please try again."),
  tooLarge: refusal(STATUS.tooLarge, "bad_request", "Something went wrong. Please try again."),
  signInDown: refusal(STATUS.unavailable, "sign_in_unreachable", "We could not check your sign-in. Try again in a moment."),
  walletNotReady: refusal(STATUS.conflict, "wallet_not_ready", "Your wallet is being created. This takes a moment."),
  // Also the answer for someone else's transfer: it must look exactly like an unknown one.
  notFound: refusal(STATUS.notFound, "not_found", "Transfer not found."),
  badAddress: refusal(STATUS.badRequest, "bad_address", "This is not a valid Solana address."),
  ownWallet: refusal(STATUS.badRequest, "own_wallet", "This is your wallet in this app. Enter an outside address."),
  insufficient: refusal(STATUS.badRequest, "insufficient", "Your balance does not cover this amount and the network fee."),
  depositOpen: refusal(STATUS.conflict, "deposit_open", "You already have a private deposit waiting for payment. Open it in Your transfers."),
  windowClosed: refusal(STATUS.conflict, "window_closed", "The time to pay this transfer is over. Nothing was sent. Start a new withdrawal."),
  alreadyPaid: refusal(STATUS.conflict, "already_paid", "A payment for this transfer is already on its way. Nothing more was sent."),
  notPayable: refusal(STATUS.conflict, "not_payable", "This transfer cannot be paid now."),
  notSignable: refusal(STATUS.conflict, "not_signable", "This payment is no longer waiting for your signature. Nothing more was sent."),
  badSignature: refusal(STATUS.badRequest, "bad_signature", "Your wallet did not sign the expected payment. Nothing was sent. Try again."),
  solanaDown: refusal(STATUS.unavailable, "solana_unreachable", "We could not reach the Solana network. Nothing was sent. Try again in a moment."),
  refundRefused: refusal(STATUS.conflict, "refund_refused", "This transfer cannot be refunded now."),
  refundBusy: refusal(STATUS.unavailable, "refund_busy", "The service is busy or paused. Nothing was refunded yet. Try again later."),
  badRecoveryCode: refusal(STATUS.badRequest, "bad_recovery_code", "This Recovery Code is not valid. Check it and try again."),
  full: refusal(STATUS.unavailable, "full", "Too many transfers are waiting right now. Please try again in a few minutes."),
  busy: refusal(STATUS.unavailable, "busy", "The service is busy or paused. Nothing was started. Try again later."),
  unverified: refusal(STATUS.unavailable, "unverified", "We could not verify the service. Nothing was sent."),
  noConnection: refusal(STATUS.unavailable, "no_connection", "We could not open a secure connection. Please try again later."),
  generic: refusal(STATUS.unavailable, "generic", "Something went wrong. Please try again."),
} as const;

export const amountRefusal = {
  privateRange: (min: string, max: string) => new AppError(STATUS.badRequest, "bad_amount", `Amount must be ${min} to ${max} SOL.`),
  publicMinimum: (min: string) => new AppError(STATUS.badRequest, "bad_amount", `Amount must be at least ${min} SOL.`),
  keepRent: (min: string) => new AppError(STATUS.badRequest, "keep_rent", `Withdraw everything with Max, or leave at least ${min} SOL in your wallet.`),
};

export const REFUND_SENTENCE = {
  requested: "Refund requested.",
  requestedUntracked: "Refund requested. The SOL goes back to the wallet that paid; check it there.",
  unknownTracked: "Your refund request may have gone through. Checking...",
  unknownUntracked: "Your refund request may have gone through. Check the wallet that paid.",
} as const;

/** A failed `createTransfer`: nothing was started in any of these cases. */
export function createRefusal(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof PolicyValidationError && error.code === "INVALID_DESTINATION_ADDRESS") return refuse.badAddress();
  if (error instanceof CommandError && error.code === "REJECTED_RESOURCE_CAP") return refuse.full();
  if (error instanceof CommandError && error.code === "RETRYABLE_BUSY") return refuse.busy();
  if (error instanceof AttestationError) return refuse.unverified();
  if (error instanceof TransportError) return refuse.noConnection();
  return refuse.generic();
}

/**
 * A failed `refundTransfer`. Returns a sentence instead of an error when the request may have been
 * accepted: the page then keeps following the transfer.
 */
export function refundRefusal(error: unknown, byCode: boolean): AppError | { maybeAccepted: string } {
  if (error instanceof AppError) return error;
  const maybeAccepted = { maybeAccepted: byCode ? REFUND_SENTENCE.unknownUntracked : REFUND_SENTENCE.unknownTracked };
  if (error instanceof PolicyValidationError) return byCode ? refuse.badRecoveryCode() : refuse.generic();
  if (error instanceof CommandError && error.code === "REJECTED_STATE") return refuse.refundRefused();
  if (error instanceof CommandError && error.code === "RETRYABLE_BUSY") return refuse.refundBusy();
  if (error instanceof TransportError) return maybeAccepted;
  // The request left but its answer was lost.
  if (error instanceof CommandError && error.code === "REJECTED_STALE_JOB" && error.coordinatorCode === undefined) return maybeAccepted;
  return refuse.generic();
}

/** What a log line may say about an error: a class and a code, never its message. */
export function errorLabel(error: unknown): string {
  if (error instanceof AppError) return error.code;
  if (isInvisibleError(error)) return `${error.name} ${error.code}`;
  if (error instanceof RpcError) return `RpcError ${error.kind}`;
  return error instanceof Error ? error.name : "unknown error";
}
