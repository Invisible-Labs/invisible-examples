// The start screen: amount, recipient, payout window, and one action button whose label says what
// is missing ("Connect wallet", "Paste an address", ...) until the transfer can be opened.
import { isAddress } from "@solana/kit";
import { MAX_ENTRY_AMOUNT_LAMPORTS, MIN_ENTRY_AMOUNT_LAMPORTS, type PayoutWindow } from "@invisible-labs/sdk/transfer";
import { useRef, useState, type FormEvent } from "react";
import { AMOUNT_RANGE_TEXT, PAYOUT_WINDOW_HELP, PAYOUT_WINDOW_LABEL } from "./copy.ts";
import { lamportsToSolString, solToLamports } from "./solanaPay.ts";
import { Block, Icon } from "./ui.tsx";

const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
const DEFAULT_AMOUNT = lamportsToSolString(MIN_ENTRY_AMOUNT_LAMPORTS);

export type SendInput = { amountLamports: number; destination: string; payoutWindow: PayoutWindow };
type Props = {
  walletConnected: boolean;
  busy: boolean;
  error: string | null;
  onConnectWallet: () => void;
  onSend: (input: SendInput) => void;
};

export function SendForm({ walletConnected, busy, error, onConnectWallet, onSend }: Props) {
  const [amount, setAmount] = useState(DEFAULT_AMOUNT);
  const [destination, setDestination] = useState("");
  const [payoutWindow, setPayoutWindow] = useState<PayoutWindow>("instant");
  const destinationInput = useRef<HTMLInputElement>(null);

  const amountLamports = solToLamports(amount);
  const to = destination.trim();
  // What still blocks the transfer, as the label of the (disabled) action button.
  const missing =
    amountLamports === null ? "Enter an amount"
    : amountLamports < MIN_ENTRY_AMOUNT_LAMPORTS || amountLamports > MAX_ENTRY_AMOUNT_LAMPORTS ? AMOUNT_RANGE_TEXT
    : to === "" ? "Paste an address"
    : !isAddress(to) ? "Enter a valid address"
    : null;

  const paste = () =>
    navigator.clipboard.readText().then(
      (text) => setDestination(text.trim()),
      () => destinationInput.current?.focus(), // clipboard not readable: the user pastes by hand
    );

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (missing === null && amountLamports !== null && !busy) onSend({ amountLamports, destination: to, payoutWindow });
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <Block label={<label htmlFor="amount">You send</label>} aside={<span className="help">{AMOUNT_RANGE_TEXT}</span>}>
        <div className="field-row">
          <input id="amount" name="amount" className="amount-input" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="pill token"><span className="token-dot" aria-hidden="true" />SOL</span>
        </div>
      </Block>
      <div className="arrow" aria-hidden="true"><Icon name="down" /></div>
      {/* A long address is cut by the field: once valid it is shown in full, to be checked before sending. */}
      <Block label={<label htmlFor="destination">To</label>} help={isAddress(to) ? <code className="address">{to}</code> : "One you have never used is best."}>
        <div className="field-row">
          <input
            id="destination" name="destination" ref={destinationInput} className="text-input mono" placeholder="Enter wallet address"
            autoComplete="off" spellCheck={false} value={destination} onChange={(e) => setDestination(e.target.value)}
          />
          <button type="button" className="pill" onClick={paste}><Icon name="copy" />Paste</button>
        </div>
      </Block>
      <Block label={<span id="window-label">Payout window</span>} help={PAYOUT_WINDOW_HELP[payoutWindow]}>
        {/* Radio buttons: arrow keys and screen readers work without any script. */}
        <div className="segmented" role="radiogroup" aria-labelledby="window-label">
          {PAYOUT_WINDOWS.map((value) => (
            <label key={value}>
              <input type="radio" name="window" value={value} checked={payoutWindow === value} onChange={() => setPayoutWindow(value)} />
              <span>{value === "instant" && <Icon name="bolt" />}{PAYOUT_WINDOW_LABEL[value]}</span>
            </label>
          ))}
        </div>
      </Block>
      {error && <p role="alert" className="error">{error}</p>}
      {!walletConnected ? (
        <button type="button" className="action" onClick={onConnectWallet}>Connect wallet</button>
      ) : (
        <button className="action" disabled={missing !== null || busy}>
          {busy ? "Verifying the service..." : (missing ?? "Send privately")}
        </button>
      )}
    </form>
  );
}
