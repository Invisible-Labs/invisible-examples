// The open private deposit, laid out like any deposit modal: QR code, one-time address with a copy
// button, the accepted range and the time left, a short warning and one big "Copy address". The
// full rule stays one click away. The request carries no amount: the user picks it in their
// wallet, and the first transfer in the range sets it. The server stops sending the address once
// the window is too short or SOL was seen on it (a second payment is not credited), and this view
// goes away.
import { useEffect, useState, type ReactNode } from "react";
import { DEPOSIT_RULE_TEXT, depositRangeText, localTime, NETWORK_WARNING_TEXT, PRIVATE_DEPOSIT_PAYER_TEXT } from "./copy.ts";
import { solanaPayUri } from "./money.ts";
import { AddressField, CopyButton, EyeMark, QrCode, Warning } from "./ui.tsx";

const TICK_MS = 1_000;

type Props = {
  address: string; minLamports: number; maxLamports: number; sendBeforeMs: number;
  /** Shown above the big button: the Recovery Code, right after creation. */
  children?: ReactNode;
};

function countdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** `sendBeforeMs` already keeps the SDK's safety margin before the real deadline. */
export function DepositRequest({ address, minLamports, maxLamports, sendBeforeMs, children }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const remaining = sendBeforeMs - now;
  if (remaining <= 0) return null; // the parent shows that the window closed

  return (
    <>
      <div className="private-banner">
        <span className="private-tag"><EyeMark />Private</span>
        <span className="deadline">before {localTime(sendBeforeMs)} <span role="timer" className="timer" aria-label="Time left">{countdown(remaining)}</span></span>
      </div>
      <QrCode uri={solanaPayUri(address)} label="QR code of this deposit address for a mobile wallet" />
      <div className="field-group">
        <span className="field-label">One-time deposit address</span>
        <AddressField address={address} />
      </div>
      <p className="help">{depositRangeText(minLamports, maxLamports)}, in one transfer from a wallet you own.</p>
      <Warning>{NETWORK_WARNING_TEXT}</Warning>
      <details className="more">
        <summary>Deposit rules</summary>
        <p className="help">{DEPOSIT_RULE_TEXT}</p>
        <p className="help">{PRIVATE_DEPOSIT_PAYER_TEXT}</p>
      </details>
      {children}
      <CopyButton text={address} label="Copy address" big />
    </>
  );
}
