// The open deposit: exact amount, address, a Solana Pay QR code for mobile wallets, and a
// one-click payment from the connected wallet. All of it disappears once a deposit sent now could
// land too late (depositWindowRemainingMs keeps a 5 min margin before the deadline), or once a
// payment was started: a second payment is not credited.
import { depositWindowRemainingMs, type Transfer } from "@invisible-labs/sdk/transfer";
import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { localTime, PAYMENT_SENT_TEXT, WINDOW_CLOSED_TEXT } from "./copy.ts";
import { lamportsToSolString, solanaPayUri } from "./solanaPay.ts";
import { Block, CopyButton, shortAddress } from "./ui.tsx";

const TICK_MS = 1_000;
const QR_SIZE_PX = 132;

type Props = {
  transfer: Pick<Transfer, "depositAddress" | "amountLamports" | "depositExpiresAtMs">;
  /** Signature returned by the wallet. A signature is not yet a credited deposit. */
  paidWith?: string;
  payBusy?: boolean;
  /** The wallet failed without a clear refusal: the payment may have left, so paying again is not offered. */
  payUnsure?: boolean;
  walletConnected: boolean;
  onPay: () => void;
};

/** Time left to send the deposit, refreshed every second. 0: the window is closed. */
function useRemainingMs(depositExpiresAtMs: number): number {
  const [remaining, setRemaining] = useState(() => depositWindowRemainingMs(depositExpiresAtMs));
  useEffect(() => {
    const timer = setInterval(() => setRemaining(depositWindowRemainingMs(depositExpiresAtMs)), TICK_MS);
    return () => clearInterval(timer);
  }, [depositExpiresAtMs]);
  return remaining;
}

function countdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function DepositRequest({ transfer, paidWith, payBusy, payUnsure, walletConnected, onPay }: Props) {
  const remaining = useRemainingMs(transfer.depositExpiresAtMs);
  // Last moment a deposit may be sent; the SDK keeps a safety margin before the real deadline.
  const [sendBeforeMs] = useState(() => Date.now() + depositWindowRemainingMs(transfer.depositExpiresAtMs));

  if (paidWith) {
    return (
      <Block label="Payment" aside={<CopyButton text={paidWith} label="Copy signature" />}>
        <p role="status">{PAYMENT_SENT_TEXT}</p>
        <p className="help mono">{shortAddress(paidWith)}</p>
      </Block>
    );
  }
  if (payUnsure) return null; // the parent shows why
  if (remaining <= 0) return <Block><p className="closed">{WINDOW_CLOSED_TEXT}</p></Block>;

  const amount = lamportsToSolString(transfer.amountLamports);
  const uri = solanaPayUri(transfer.depositAddress, transfer.amountLamports);
  const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`;
  return (
    <>
      <Block
        label="Send exactly"
        aside={<span className="help">Before {localTime(sendBeforeMs)} · <span role="timer" className="mono" aria-label="Time left">{countdown(remaining)}</span></span>}
      >
        <div className="field-row">
          <strong className="amount">{amount} <small>SOL</small></strong>
          <CopyButton text={amount} label="Copy" />
        </div>
      </Block>
      <Block label="To this address" help="Any other amount, or a late payment, will not be credited.">
        <div className="field-row">
          <code className="address">{transfer.depositAddress}</code>
          <CopyButton text={transfer.depositAddress} label="Copy" />
        </div>
      </Block>
      <button type="button" className="action pay-button" disabled={payBusy} onClick={onPay}>
        {payBusy ? "Confirm in your wallet..." : walletConnected ? "Pay with wallet" : "Connect wallet"}
      </button>
      {/* Hidden while the wallet prompt is open: scanning it too would pay twice. */}
      {!payBusy && (
        <Block>
          <div className="pay">
            <img className="qr" src={qr} alt="QR code of this payment for a mobile wallet" data-uri={uri} width={QR_SIZE_PX} height={QR_SIZE_PX} />
            <div>
              <p>Or scan with a mobile wallet.</p>
              <p className="help">Send from a wallet you own, not an exchange: a refund goes back to the sending wallet.</p>
            </div>
          </div>
        </Block>
      )}
    </>
  );
}
