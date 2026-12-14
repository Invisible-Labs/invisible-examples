// The open private deposit: exact amount, send-before time, one-time address and a Solana Pay QR
// code. The user pays from an outside wallet. The server stops sending the address once the window
// is too short or SOL was seen on it (a second payment is not credited), and this view goes away.
import { useEffect, useState } from "react";
import { localTime } from "./copy.ts";
import { lamportsToSolString, solanaPayUri } from "./money.ts";
import { Block, CopyButton, QrCode } from "./ui.tsx";

const TICK_MS = 1_000;

type Props = { amountLamports: number; address: string; sendBeforeMs: number };

function countdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** `sendBeforeMs` already keeps the SDK's safety margin before the real deadline. */
export function DepositRequest({ amountLamports, address, sendBeforeMs }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const remaining = sendBeforeMs - now;
  if (remaining <= 0) return null; // the parent shows that the window closed

  const amount = lamportsToSolString(amountLamports);
  return (
    <>
      <Block
        label="Send exactly"
        aside={<span className="deadline">before {localTime(sendBeforeMs)} <span role="timer" className="badge" data-tone="wait" aria-label="Time left">{countdown(remaining)}</span></span>}
      >
        <div className="field-row">
          <strong className="amount">{amount} <small>SOL</small></strong>
          <CopyButton text={amount} />
        </div>
      </Block>
      <Block label="To this one-time address" help="One payment only. Any other amount, or a late payment, will not be credited.">
        <div className="field-row">
          <code className="address">{address}</code>
          <CopyButton text={address} />
        </div>
      </Block>
      <Block help="Scan with a mobile wallet, or send by hand. Use a regular wallet you own, not an exchange, a multisig or a smart wallet: a refund goes back to the sending wallet.">
        <QrCode uri={solanaPayUri(address, amountLamports)} label="QR code of this payment for a mobile wallet" />
      </Block>
    </>
  );
}
