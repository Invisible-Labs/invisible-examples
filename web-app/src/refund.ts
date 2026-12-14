// Refunds: by transfer id (the page still has the record) or by Recovery Code alone (no stored
// data needed). Both return a sentence for the user; an error is never shown raw.
import { CommandError, PolicyValidationError, StorageError, TransportError } from "@invisible-labs/sdk";
import { refundTransfer, type TransferClient } from "@invisible-labs/sdk/transfer";

export const REFUND_TEXT = {
  requested: "Refund requested.",
  requestedUntracked: "Refund requested. The SOL goes back to the wallet you paid from; check it there.",
  invalidCode: "This Recovery Code is not valid. Check it and try again.",
  refused: "This transfer cannot be refunded now.",
  unknown: "Your refund request may have gone through. Check the wallet you paid from.",
  unknownTracked: "Your refund request may have gone through. Checking...",
  busy: "The service is busy or paused. Nothing was refunded yet. Try again later.",
  missingRecord: "This page no longer has this transfer. Enter its Recovery Code in 'Recover with a code'.",
  generic: "Something went wrong. Please try again.",
} as const;

/** `byCode`: the user typed a Recovery Code (the form); otherwise the page follows the transfer. */
function refundErrorText(error: unknown, byCode: boolean): string {
  const unknown = byCode ? REFUND_TEXT.unknown : REFUND_TEXT.unknownTracked;
  if (error instanceof PolicyValidationError) return byCode ? REFUND_TEXT.invalidCode : REFUND_TEXT.generic;
  if (error instanceof StorageError && error.code === "STORAGE_KEY_MISSING") return REFUND_TEXT.missingRecord;
  if (error instanceof CommandError && error.code === "REJECTED_STATE") return REFUND_TEXT.refused;
  if (error instanceof CommandError && error.code === "RETRYABLE_BUSY") return REFUND_TEXT.busy;
  if (error instanceof TransportError) return unknown;
  // The request left but its answer was lost: the refund may have been accepted.
  if (error instanceof CommandError && error.code === "REJECTED_STALE_JOB" && error.coordinatorCode === undefined) {
    return unknown;
  }
  return REFUND_TEXT.generic;
}

/** The refund button: the SDK uses the Recovery Code it stored for this transfer. */
export async function refundStoredTransfer(client: Promise<TransferClient>, transferId: string): Promise<string> {
  try {
    await refundTransfer(await client, transferId);
    return REFUND_TEXT.requested;
  } catch (error) {
    return refundErrorText(error, false);
  }
}

/** The Recovery Code form: works when this page has no data left about the transfer. */
export async function refundWithRecoveryCode(client: Promise<TransferClient>, input: string): Promise<string> {
  try {
    const accepted = await refundTransfer(await client, { recoveryCode: input.trim() });
    // tracked: this page still follows the transfer and will show "refunded" by itself.
    return accepted.tracked ? REFUND_TEXT.requested : REFUND_TEXT.requestedUntracked;
  } catch (error) {
    return refundErrorText(error, true);
  }
}
