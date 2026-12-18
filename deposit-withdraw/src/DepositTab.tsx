// The deposit screen, as in any app: the QR code and the address of the user's wallet, at once.
// On the same screen, the Private switch (off by default). Turning it on asks the server for a
// private transfer to that same wallet and shows its one-time deposit address in place of the
// wallet address; turning it off shows the wallet address again. No amount to type: the user picks
// it in their wallet, and the amount received is credited. The two addresses are never on screen
// together: a user who pays the wallet address directly gets a normal, public deposit.
import { useState } from "react";
import type { AppState, OperationView } from "../shared/api.ts";
import { NETWORK_WARNING_TEXT, outcomeText, PRIVATE_DEPOSIT_HELP, progressText, PUBLIC_DEPOSIT_HELP, PUBLIC_DEPOSIT_RULE_TEXT } from "./copy.ts";
import { DepositRequest } from "./DepositRequest.tsx";
import { TransactionLinks } from "./OperationDetail.tsx";
import { solanaPayUri } from "./money.ts";
import { RecoveryCode } from "./RecoveryCode.tsx";
import { AddressField, AssetRow, CopyButton, PrivateSwitch, QrCode, Warning } from "./ui.tsx";

const LOADING_TEXT = "Getting a private address...";

type Props = {
  state: AppState;
  busy: boolean;
  error: string | null;
  /** A private deposit of this account whose address can still be paid, if any. */
  waiting: OperationView | undefined;
  /** Recovery Codes of the transfers created since the page loaded. */
  codes: Record<string, string>;
  /** When the state was read: the deposit window counts down from there. */
  readAtMs: number;
  /** Opens a private deposit. Answers its id, or null when it could not. */
  onCreate: () => Promise<string | null>;
  onOpen: (id: string) => void;
};

export function DepositTab({ state, busy, error, waiting, codes, readAtMs, onCreate, onOpen }: Props) {
  const wallet = state.account.walletAddress;
  const [isPrivate, setPrivate] = useState(false);
  /** The private deposit opened from this screen, followed after its address goes away. */
  const [shownId, setShownId] = useState<string | null>(null);
  const shown = state.operations.find((operation) => operation.id === shownId) ?? waiting;

  /** A new private address, unless one can still be paid. */
  async function requestAddress() {
    if (busy) return;
    const id = await onCreate();
    if (id) setShownId(id);
  }
  function onToggle(on: boolean) {
    setPrivate(on);
    if (!on) return;
    if (waiting) setShownId(waiting.id);
    else void requestAddress();
  }

  return (
    <div className="stack">
      <AssetRow />
      <PrivateSwitch id="private-deposit" help={isPrivate ? PRIVATE_DEPOSIT_HELP : PUBLIC_DEPOSIT_HELP} checked={isPrivate} onChange={onToggle} />
      {!isPrivate ? (
        <>
          <QrCode uri={solanaPayUri(wallet)} label="QR code of your deposit address" />
          <div className="field-group">
            <span className="field-label">Your SOL deposit address</span>
            <AddressField address={wallet} className="wallet-address" />
          </div>
          <p className="help">{PUBLIC_DEPOSIT_RULE_TEXT}</p>
          <Warning>{NETWORK_WARNING_TEXT}</Warning>
          <CopyButton text={wallet} label="Copy address" big />
        </>
      ) : busy ? (
        <div className="qr-placeholder" role="status"><span className="spinner" aria-hidden="true" />{LOADING_TEXT}</div>
      ) : shown?.depositRequest ? (
        <PrivateAddress key={shown.id} operation={shown} readAtMs={readAtMs} recoveryCode={codes[shown.id]} />
      ) : shown ? (
        // Paid (the address is gone), delivered, or its window closed: where it stands, and the transfer.
        <>
          <p className="phase lead" role="status">{shown.outcome === null ? progressText(shown) : outcomeText({ ...shown, outcome: shown.outcome })}</p>
          <TransactionLinks operation={shown} />
          <button type="button" className="action secondary" onClick={() => onOpen(shown.id)}>View transfer</button>
          {(shown.outcome !== null || (shown.phase === "awaiting_deposit" && !shown.paymentSeen)) && (
            <button type="button" className="action" onClick={() => void requestAddress()}>New private address</button>
          )}
        </>
      ) : (
        <>
          {error && <p role="alert" className="error">{error}</p>}
          <button type="button" className="action" onClick={() => void requestAddress()}>{error ? "Try again" : "Get a private address"}</button>
        </>
      )}
    </div>
  );
}

/** The one-time address of a private deposit, with its Recovery Code folded underneath. */
function PrivateAddress({ operation, readAtMs, recoveryCode }: { operation: OperationView; readAtMs: number; recoveryCode: string | undefined }) {
  const request = operation.depositRequest!;
  // Fixed at the first render: later polls would move the time by their own delay.
  const [sendBeforeMs] = useState(() => readAtMs + request.remainingMs);
  return (
    <DepositRequest address={request.address} minLamports={request.minLamports} maxLamports={request.maxLamports} sendBeforeMs={sendBeforeMs}>
      {recoveryCode && <RecoveryCode transferId={operation.id} code={recoveryCode} summary="private deposit" refundTo="the wallet you paid from" />}
    </DepositRequest>
  );
}
