// The deposit screen. Toggle off: the wallet address, as in any app. Toggle on: an amount first,
// then the server opens a private transfer to that same wallet and the page shows its one-time
// deposit address instead. The two addresses are never on screen together: a user who pays the
// wallet address directly gets a normal, public deposit.
import { useState, type FormEvent } from "react";
import type { AppState, OperationView } from "../shared/api.ts";
import { PRIVATE_DEPOSIT_HELP, PRIVATE_DEPOSIT_OFF_HELP, PUBLIC_DEPOSIT_HELP } from "./copy.ts";
import { lamportsToSolString, sol, solanaPayUri, solToLamports } from "./money.ts";
import { Block, CopyButton, PrivateSwitch, QrCode } from "./ui.tsx";

type Props = {
  state: AppState;
  busy: boolean;
  error: string | null;
  /** A private deposit of this account still waiting for its payment, if any. */
  waiting: OperationView | undefined;
  onCreate: (amountSol: string) => void;
  onOpen: (id: string) => void;
};

export function DepositTab({ state, busy, error, waiting, onCreate, onOpen }: Props) {
  const { privateMinLamports: min, privateMaxLamports: max } = state.limits;
  // A private deposit already waiting: open on it, never on the public address.
  const [isPrivate, setPrivate] = useState(waiting !== undefined);
  const [amount, setAmount] = useState(() => lamportsToSolString(min));
  const range = `From ${lamportsToSolString(min)} to ${sol(max)}`;
  const amountLamports = solToLamports(amount);
  const missing = amountLamports === null ? "Enter an amount" : amountLamports < min || amountLamports > max ? range : null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (missing === null && !busy) onCreate(amount.trim());
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <PrivateSwitch id="private-deposit" label="Private deposit" help={isPrivate ? PRIVATE_DEPOSIT_HELP : PRIVATE_DEPOSIT_OFF_HELP} checked={isPrivate} onChange={setPrivate} />
      {!isPrivate ? (
        <>
          <Block label="Your deposit address" help={PUBLIC_DEPOSIT_HELP}>
            <div className="field-row">
              <code className="address wallet-address">{state.account.walletAddress}</code>
              <CopyButton text={state.account.walletAddress} />
            </div>
          </Block>
          <Block>
            <QrCode uri={solanaPayUri(state.account.walletAddress)} label="QR code of your deposit address" />
          </Block>
        </>
      ) : waiting ? (
        // One unpaid private deposit at a time: each holds a slot shared with every other app.
        <>
          <Block><p className="phase">A private deposit of {sol(waiting.amountLamports)} is waiting for your payment.</p></Block>
          <button type="button" className="action" onClick={() => onOpen(waiting.id)}>Show payment details</button>
        </>
      ) : (
        <>
          <Block label={<label htmlFor="deposit-amount">You deposit</label>} aside={<span className="help">{range}</span>} help="Next: a one-time address and a deadline to send exactly this amount from a wallet you own.">
            <div className="field-row">
              <input id="deposit-amount" name="amount" className="amount-input" inputMode="decimal" autoComplete="off" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <span className="pill token"><span className="token-dot" aria-hidden="true" />SOL</span>
            </div>
          </Block>
          {error && <p role="alert" className="error">{error}</p>}
          <button className="action" disabled={missing !== null || busy}>{busy ? "Verifying the service..." : (missing ?? "Get a deposit address")}</button>
        </>
      )}
    </form>
  );
}
