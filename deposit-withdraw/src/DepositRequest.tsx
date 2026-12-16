// The open private deposit: one-time address, accepted range, send-before time and a Solana Pay QR
// code of the address only. The request carries no amount: the user picks it in their wallet, and
// the first transfer in the range sets it. The server stops sending the address once the window is
// too short or SOL was seen on it (a second payment is not credited), and this view goes away.
import { useEffect, useState } from "react";
import { DEPOSIT_RULE_TEXT, depositRangeText, localTime } from "./copy.ts";
import { solanaPayUri } from "./money.ts";
import { Block, CopyButton, QrCode } from "./ui.tsx";

const TICK_MS = 1_000;

type Props = { address: string; minLamports: number; maxLamports: number; sendBeforeMs: number };

function countdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** `sendBeforeMs` already keeps the SDK's safety margin before the real deadline. */
export function DepositRequest({ address, minLamports, maxLamports, sendBeforeMs }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const remaining = sendBeforeMs - now;
  if (remaining <= 0) return null; // the parent shows that the window closed

  return (
    <>
      <Block
        label={depositRangeText(minLamports, maxLamports)}
        aside={<span className="deadline">before {localTime(sendBeforeMs)} <span role="timer" className="badge" data-tone="wait" aria-label="Time left">{countdown(remaining)}</span></span>}
        help={DEPOSIT_RULE_TEXT}
      >
        <div className="field-row">
          <code className="address">{address}</code>
          <CopyButton text={address} />
        </div>
      </Block>
      <Block help="Scan with a mobile wallet, or send by hand. Use a regular wallet you own, not an exchange, a multisig or a smart wallet: a refund goes back to the sending wallet.">
        <QrCode uri={solanaPayUri(address)} label="QR code of this deposit address for a mobile wallet" />
      </Block>
    </>
  );
}
