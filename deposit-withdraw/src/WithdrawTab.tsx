// The withdraw screen: amount, outside address, and the Private toggle. On: the server opens a
// private transfer to that address and the user's wallet in the app pays its deposit address. Off:
// one direct, public transfer. Either way the server asks nothing more after the confirmation, so
// the page asks first.
import type { PayoutWindow } from "@invisible-labs/sdk/transfer";
import { useRef, useState, type FormEvent } from "react";
import type { AppState } from "../shared/api.ts";
import { PAYOUT_WINDOW_HELP, PAYOUT_WINDOW_LABEL, PRIVATE_WITHDRAW_HELP } from "./copy.ts";
import { lamportsToSolString, looksLikeAddress, sol, solToLamports } from "./money.ts";
import { Block, Icon, PrivateSwitch } from "./ui.tsx";

const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
const PUBLIC_WITHDRAW_HELP = "Toggle off: one direct transfer. Anyone can see that your wallet here paid this address.";

export type WithdrawInput = { amountSol: string; destination: string; isPrivate: boolean; payoutWindow: PayoutWindow };
type Props = { state: AppState; busy: boolean; error: string | null; onWithdraw: (input: WithdrawInput) => void };

export function WithdrawTab({ state, busy, error, onWithdraw }: Props) {
  const { privateMinLamports: min, privateMaxLamports: max, networkFeeLamports: fee, rentExemptMinLamports: rentMin } = state.limits;
  const balance = state.balanceLamports;
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const [isPrivate, setPrivate] = useState(false);
  const [payoutWindow, setPayoutWindow] = useState<PayoutWindow>("instant");
  const [confirming, setConfirming] = useState(false);
  const destinationInput = useRef<HTMLInputElement>(null);
  /** Any edit cancels a pending confirmation: what is confirmed is what is on screen. */
  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    setConfirming(false);
    set(value);
  };

  const range = `From ${lamportsToSolString(min)} to ${sol(max)}`;
  const amountLamports = solToLamports(amount);
  const to = destination.trim();
  const spendable = balance === null ? null : Math.max(0, balance - fee);
  const left = amountLamports === null || spendable === null ? null : spendable - amountLamports;
  // What still blocks the withdrawal, as the label of the (disabled) action button.
  const missing =
    amountLamports === null || amountLamports === 0 ? "Enter an amount"
    : isPrivate && (amountLamports < min || amountLamports > max) ? range
    : !isPrivate && amountLamports < rentMin ? `At least ${sol(rentMin)}`
    : left !== null && left < 0 ? "Not enough balance"
    : left !== null && left > 0 && left < rentMin ? `Use Max, or leave ${sol(rentMin)}`
    : to === "" ? "Paste an address"
    : !looksLikeAddress(to) ? "Enter a valid address"
    : to === state.account.walletAddress ? "Enter an outside address"
    : null;

  const paste = () =>
    navigator.clipboard.readText().then(
      (text) => edit(setDestination)(text.trim()),
      () => destinationInput.current?.focus(), // clipboard not readable: the user pastes by hand
    );
  const useMax = () => {
    if (spendable !== null) edit(setAmount)(lamportsToSolString(isPrivate ? Math.min(spendable, max) : spendable));
  };

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (missing !== null || busy) return;
    if (!confirming) return setConfirming(true);
    setConfirming(false);
    onWithdraw({ amountSol: amount.trim(), destination: to, isPrivate, payoutWindow });
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <Block label={<label htmlFor="withdraw-amount">You withdraw</label>} aside={spendable !== null && <button type="button" className="pill max" onClick={useMax}>Max</button>}>
        <div className="field-row">
          <input id="withdraw-amount" name="amount" className="amount-input" inputMode="decimal" autoComplete="off" placeholder="0" value={amount} onChange={(event) => edit(setAmount)(event.target.value)} />
          <span className="pill token"><span className="token-dot" aria-hidden="true" />SOL</span>
        </div>
      </Block>
      {/* A long address is cut by the field: once it looks right it is shown in full, to be checked. */}
      <Block label={<label htmlFor="destination">To</label>} help={looksLikeAddress(to) ? <code className="address">{to}</code> : "An address outside this app. One you have never used is best."}>
        <div className="field-row">
          <input
            id="destination" name="destination" ref={destinationInput} className="text-input mono" placeholder="Enter wallet address"
            autoComplete="off" spellCheck={false} value={destination} onChange={(event) => edit(setDestination)(event.target.value)}
          />
          <button type="button" className="pill" onClick={paste}><Icon name="copy" />Paste</button>
        </div>
      </Block>
      <PrivateSwitch id="private-withdraw" label="Private withdraw" help={isPrivate ? `${PRIVATE_WITHDRAW_HELP} ${range}.` : PUBLIC_WITHDRAW_HELP} checked={isPrivate} onChange={edit(setPrivate)} />
      {isPrivate && (
        <Block label={<span id="window-label">Payout window</span>} help={PAYOUT_WINDOW_HELP[payoutWindow]}>
          {/* Radio buttons: arrow keys and screen readers work without any script. */}
          <div className="segmented" role="radiogroup" aria-labelledby="window-label">
            {PAYOUT_WINDOWS.map((value) => (
              <label key={value}>
                <input type="radio" name="window" value={value} checked={payoutWindow === value} onChange={() => edit(setPayoutWindow)(value)} />
                <span>{value === "instant" && <Icon name="bolt" />}{PAYOUT_WINDOW_LABEL[value]}</span>
              </label>
            ))}
          </div>
        </Block>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      {confirming && missing === null && amountLamports !== null && (
        <Block>
          <p className="confirm" role="status">
            Send {sol(amountLamports)} {isPrivate ? "privately " : ""}to <code className="address">{to}</code>?
            {isPrivate ? ` Delivery: ${PAYOUT_WINDOW_LABEL[payoutWindow].toLowerCase()} once matched, no guaranteed time. The recipient gets slightly less: fees are taken from the amount.` : " This transfer is public and cannot be undone."}
          </p>
        </Block>
      )}
      <button className="action" disabled={missing !== null || busy}>
        {busy ? (isPrivate ? "Verifying the service..." : "Sending...") : (missing ?? (confirming ? "Confirm" : isPrivate ? "Withdraw privately" : "Withdraw"))}
      </button>
      {confirming && !busy && <button type="button" className="action secondary" onClick={() => setConfirming(false)}>Back</button>}
    </form>
  );
}
