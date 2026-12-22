// The start screen: recipient, payout window, and one action button whose label says what is
// missing ("Connect wallet", "Paste an address", ...) until the transfer can be opened. No amount:
// the request carries none, the deposit sent afterwards sets it.
import { isAddress } from "@solana/kit";
import type { PayoutWindow } from "@invisible-labs/sdk/transfer";
import { useRef, useState, type FormEvent } from "react";
import { PAYOUT_WINDOW_HELP, PAYOUT_WINDOW_LABEL } from "./copy.ts";
import { Block, Icon } from "./ui.tsx";

const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];

export type SendInput = { destination: string; payoutWindow: PayoutWindow };
type Props = {
  walletConnected: boolean;
  busy: boolean;
  error: string | null;
  onConnectWallet: () => void;
  onSend: (input: SendInput) => void;
};

export function SendForm({ walletConnected, busy, error, onConnectWallet, onSend }: Props) {
  const [destination, setDestination] = useState("");
  const [payoutWindow, setPayoutWindow] = useState<PayoutWindow>("instant");
  const destinationInput = useRef<HTMLInputElement>(null);

  const to = destination.trim();
  // What still blocks the transfer, as the label of the (disabled) action button.
  const missing =
    to === "" ? "Paste an address"
    : !isAddress(to) ? "Enter a valid address"
    : null;

  const paste = () =>
    navigator.clipboard.readText().then(
      (text) => setDestination(text.trim()),
      () => destinationInput.current?.focus(), // clipboard not readable: the user pastes by hand
    );

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (missing === null && !busy) onSend({ destination: to, payoutWindow });
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      {/* A long address is cut by the field: once valid it is shown in full, to be checked before sending. */}
      <Block label={<label htmlFor="destination">Send to</label>} help={isAddress(to) ? <code className="address">{to}</code> : "One you have never used is best."}>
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
