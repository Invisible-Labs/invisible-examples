// The deposit screen, as in any app: the QR code and the address of the user's wallet, at once.
// On the same screen, the Private switch (off by default). Turning it on asks the server for a
// private transfer to that same wallet and shows its one-time deposit address in place of the
// wallet address; turning it off shows the wallet address again. No amount to type: the user picks
// it in their wallet, and the amount received is credited. The two addresses are never on screen
// together: a user who pays the wallet address directly gets a normal, public deposit.
import { useState, type ReactNode } from "react";
import type { AppState, OperationView } from "../shared/api.ts";
import { isFinished, NETWORK_WARNING_TEXT, PRIVATE_DEPOSIT_HELP, PUBLIC_DEPOSIT_HELP, PUBLIC_DEPOSIT_RULE_TEXT } from "./copy.ts";
import { solanaPayUri } from "./money.ts";
import { AddressField, AssetRow, CopyButton, PrivateSwitch, QrCode, Warning } from "./ui.tsx";

const LOADING_TEXT = "Getting a private address...";

type Props = {
  state: AppState;
  busy: boolean;
  error: string | null;
  /** A private deposit of this account whose address can still be paid, if any. */
  waiting: OperationView | undefined;
  /** Opens a private deposit. Answers its id, or null when it could not. */
  onCreate: () => Promise<string | null>;
  /** One operation in place (its address, then its compact status), with these buttons under its status. */
  renderOperation: (operation: OperationView, footer: ReactNode) => ReactNode;
  /** Closes the modal. */
  onDone: () => void;
};

export function DepositTab({ state, busy, error, waiting, onCreate, renderOperation, onDone }: Props) {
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
  /** "Done": the modal closes and the next visit starts on the wallet address. */
  function done() {
    setPrivate(false);
    setShownId(null);
    onDone();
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
      ) : shown ? (
        // Its address while it can be paid, then its status in place: received, delivered.
        renderOperation(shown, shown.depositRequest ? null : (
          <>
            {isFinished(shown) && <button type="button" className="action" onClick={() => void requestAddress()}>New deposit</button>}
            <button type="button" className="action secondary" onClick={done}>Done</button>
          </>
        ))
      ) : (
        <>
          {error && <p role="alert" className="error">{error}</p>}
          <button type="button" className="action" onClick={() => void requestAddress()}>{error ? "Try again" : "Get a private address"}</button>
        </>
      )}
    </div>
  );
}
