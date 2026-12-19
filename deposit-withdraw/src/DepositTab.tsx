// The deposit screen, as in any app: the QR code and the address of the user's wallet, at once.
// On the same screen, the Private switch (off by default). Turning it on asks the server for a
// private transfer to that same wallet and shows its one-time deposit address in place of the
// wallet address; turning it off shows the wallet address again. No amount to type: the user picks
// it in their wallet, and the amount received is credited. The two addresses are never on screen
// together: a user who pays the wallet address directly gets a normal, public deposit.
//
// Fake mode demo only: while the wallet address is on screen, an imaginary outside wallet pays it
// after a few seconds, and the same screen shows what arrived, with no click.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AppState, OperationView } from "../shared/api.ts";
import { isFinished, PRIVATE_DEPOSIT_HELP, PUBLIC_DEPOSIT_HELP, PUBLIC_DEPOSIT_RULE_TEXT } from "./copy.ts";
import { sol, solanaPayUri } from "./money.ts";
import { STEPS_TOTAL } from "./OperationDetail.tsx";
import { AddressField, AssetRow, CopyButton, PrivateSwitch, QrCode } from "./ui.tsx";

const LOADING_TEXT = "Getting a private address...";
const DELIVERED_TEXT = "Delivered";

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
  /** The deposit screen is the one on screen (modal open, Deposit tab). */
  visible: boolean;
  /** Fake mode demo only: an outside wallet pays the wallet address a few seconds from now. */
  demoDeposit?: () => void;
  /** Fake mode demo only: the screen waits for that payment, so the page checks the balance often. */
  onDemoWait: (waiting: boolean) => void;
};

export function DepositTab({ state, busy, error, waiting, onCreate, renderOperation, onDone, visible, demoDeposit, onDemoWait }: Props) {
  const wallet = state.account.walletAddress;
  const [isPrivate, setPrivate] = useState(false);
  /** Fake mode demo: the balance when the wallet address was shown, then what arrived on it. */
  const [demoBase, setDemoBase] = useState<number | null>(null);
  const [demoReceived, setDemoReceived] = useState<number | null>(null);
  const balance = state.balanceLamports;
  const balanceRef = useRef(balance);
  balanceRef.current = balance;
  // The session object is new on each render: the latest demoDeposit, without re-running the effect.
  const demoDepositRef = useRef(demoDeposit);
  demoDepositRef.current = demoDeposit;
  const demoOn = Boolean(demoDeposit) && visible && !isPrivate && demoReceived === null && balance !== null;
  // The wallet address is on screen: the demo pays it once, then waits for the balance to move. A
  // payment still on its way (tab switched, modal closed) is not paid twice: it is shown when it lands.
  useEffect(() => {
    if (!demoOn || demoBase !== null || balanceRef.current === null) return;
    setDemoBase(balanceRef.current);
    demoDepositRef.current?.();
  }, [demoOn, demoBase]);
  // The modal closed: the next visit starts on the wallet address again.
  useEffect(() => {
    if (!visible) setDemoReceived(null);
  }, [visible]);
  useEffect(() => {
    if (demoBase === null || balance === null || balance <= demoBase) return;
    setDemoReceived(balance - demoBase);
    setDemoBase(null);
  }, [balance, demoBase]);
  useEffect(() => onDemoWait(demoBase !== null), [demoBase, onDemoWait]);
  /** Leaves the delivered state: the wallet address again (and, in the demo, a new payment). */
  function newPublicDeposit() {
    setDemoReceived(null);
  }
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
    setDemoReceived(null);
    onDone();
  }
  function onToggle(on: boolean) {
    setPrivate(on);
    setDemoReceived(null);
    if (!on) return;
    if (waiting) setShownId(waiting.id);
    else void requestAddress();
  }

  return (
    <div className="stack">
      <AssetRow />
      <PrivateSwitch id="private-deposit" help={isPrivate ? PRIVATE_DEPOSIT_HELP : PUBLIC_DEPOSIT_HELP} checked={isPrivate} onChange={onToggle} />
      {!isPrivate && demoReceived !== null ? (
        // What arrived on the wallet address, in place: a direct payment lands in one step.
        <article className="stack public-delivered">
          <div className="status-compact" role="status">
            <span className="status-head" data-tone="good">{DELIVERED_TEXT}</span>
            <div className="progress" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={STEPS_TOTAL} aria-valuenow={STEPS_TOTAL} data-step={STEPS_TOTAL}><span /></div>
            <p className="help">{sol(demoReceived)} received</p>
          </div>
          <button type="button" className="action" onClick={newPublicDeposit}>New deposit</button>
          <button type="button" className="action secondary" onClick={done}>Done</button>
        </article>
      ) : !isPrivate ? (
        <>
          <QrCode uri={solanaPayUri(wallet)} label="QR code of your deposit address" />
          <div className="field-group">
            <span className="field-label">Your SOL deposit address</span>
            <AddressField address={wallet} className="wallet-address" />
          </div>
          <p className="help">{PUBLIC_DEPOSIT_RULE_TEXT}</p>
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
