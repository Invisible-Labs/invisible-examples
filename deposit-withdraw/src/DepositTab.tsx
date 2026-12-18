// The deposit screen, laid out like the deposit modal of an exchange: token and network, the
// Private row, then the address with its QR code and one big button. Private off: the wallet
// address, as in any app. Private on: no amount to type, the server opens a private transfer to
// that same wallet and the modal shows its one-time deposit address instead (OperationDetail). The
// two addresses are never on screen together: a user who pays the wallet address directly gets a
// normal, public deposit.
import { useState, type FormEvent } from "react";
import type { AppState, OperationView } from "../shared/api.ts";
import { depositRangeText, NETWORK_WARNING_TEXT, PRIVATE_DEPOSIT_HELP, PUBLIC_DEPOSIT_HELP, PUBLIC_DEPOSIT_RULE_TEXT } from "./copy.ts";
import { solanaPayUri } from "./money.ts";
import { AddressField, AssetRow, CopyButton, PrivateSwitch, QrCode, Warning } from "./ui.tsx";

type Props = {
  state: AppState;
  busy: boolean;
  error: string | null;
  /** A private deposit of this account still waiting for its payment, if any. */
  waiting: OperationView | undefined;
  onCreate: () => void;
  onOpen: (id: string) => void;
};

export function DepositTab({ state, busy, error, waiting, onCreate, onOpen }: Props) {
  const { privateMinLamports: min, privateMaxLamports: max } = state.limits;
  const wallet = state.account.walletAddress;
  // A private deposit already waiting: open on it, never on the public address.
  const [isPrivate, setPrivate] = useState(waiting !== undefined);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!busy) onCreate();
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <AssetRow />
      <PrivateSwitch id="private-deposit" help={isPrivate ? PRIVATE_DEPOSIT_HELP : PUBLIC_DEPOSIT_HELP} checked={isPrivate} onChange={setPrivate} />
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
      ) : waiting ? (
        // One unpaid private deposit at a time: each holds a slot shared with every other app.
        <>
          <p className="phase lead">A private deposit is waiting for your payment.</p>
          <button type="button" className="action" onClick={() => onOpen(waiting.id)}>Show deposit address</button>
        </>
      ) : (
        <>
          {/* No amount here: the user chooses it when they send, and the amount received is credited. */}
          <p className="phase lead">{depositRangeText(min, max)}, in one transfer.<span className="help"> You get a one-time address.</span></p>
          {error && <p role="alert" className="error">{error}</p>}
          <button className="action" disabled={busy}>{busy ? "Verifying the service..." : "Get a private address"}</button>
        </>
      )}
    </form>
  );
}
