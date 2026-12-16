// The open deposit: accepted range, address, a Solana Pay QR code of the address for mobile
// wallets, and a one-click payment from the connected wallet for an amount the user picks in the
// range. All of it disappears once a deposit sent now could land too late (depositWindowRemainingMs
// keeps a 5 min margin before the deadline), or once a payment was started: a second payment is
// not credited.
import { depositWindowRemainingMs, type Transfer } from "@invisible-labs/sdk/transfer";
import { useEffect, useState, type FormEvent } from "react";
import { renderSVG } from "uqr";
import { DEPOSIT_RULE_TEXT, localTime, PAYMENT_SENT_TEXT, rangeText, WINDOW_CLOSED_TEXT } from "./copy.ts";
import { lamportsToSolString, solanaPayUri, solToLamports } from "./solanaPay.ts";
import { Block, CopyButton, shortAddress } from "./ui.tsx";

const TICK_MS = 1_000;
const QR_SIZE_PX = 220;

/**
 * The amount typed for "Pay with wallet", in lamports, or what is wrong with it as the label of
 * the (disabled) pay button. Must sit inside the range of this request.
 */
function payAmount(
  text: string,
  range: Pick<Transfer, "minDepositLamports" | "maxDepositLamports">,
): { lamports: number } | { missing: string } {
  const lamports = solToLamports(text);
  if (lamports === null) return { missing: "Enter an amount" };
  if (lamports < range.minDepositLamports || lamports > range.maxDepositLamports) return { missing: `Between ${rangeText(range)}` };
  return { lamports };
}

type Props = {
  transfer: Pick<Transfer, "depositAddress" | "minDepositLamports" | "maxDepositLamports" | "depositExpiresAtMs">;
  /** Signature returned by the wallet. A signature is not yet a credited deposit. */
  paidWith?: string;
  payBusy?: boolean;
  /** The wallet failed without a clear refusal: the payment may have left, so paying again is not offered. */
  payUnsure?: boolean;
  walletConnected: boolean;
  /** Pays `amountLamports` from the connected wallet (or opens the wallet dialog when none is connected). */
  onPay: (amountLamports: number | null) => void;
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
  // Only used to build the wallet payment. The request carries no amount: this value is never
  // sent to createTransfer, and the deposit that lands sets the amount of the transfer.
  const [payText, setPayText] = useState(() => lamportsToSolString(transfer.minDepositLamports));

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

  const uri = solanaPayUri(transfer.depositAddress);
  const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`;
  const pay = payAmount(payText, transfer);
  const payMissing = walletConnected && "missing" in pay ? pay.missing : null;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!payBusy && payMissing === null) onPay("lamports" in pay ? pay.lamports : null);
  };
  return (
    <>
      <Block
        label="Send between"
        aside={<span className="deadline">before {localTime(sendBeforeMs)} <span role="timer" className="badge" data-tone="wait" aria-label="Time left">{countdown(remaining)}</span></span>}
      >
        <strong className="amount">{lamportsToSolString(transfer.minDepositLamports)} <small>and</small> {lamportsToSolString(transfer.maxDepositLamports)} <small>SOL</small></strong>
      </Block>
      <Block label="To this address" help={DEPOSIT_RULE_TEXT}>
        <div className="field-row">
          <code className="address">{transfer.depositAddress}</code>
          <CopyButton text={transfer.depositAddress} label="Copy" />
        </div>
      </Block>
      {/* Hidden while the wallet prompt is open: scanning it too would pay twice. */}
      {!payBusy && (
        <Block help="Scan with a mobile wallet, or pay below. Use a wallet you own, not an exchange: a refund goes back to the sending wallet.">
          <img className="qr" src={qr} alt="QR code of this payment for a mobile wallet" data-uri={uri} width={QR_SIZE_PX} height={QR_SIZE_PX} />
        </Block>
      )}
      <form onSubmit={onSubmit} className="stack" noValidate>
        {walletConnected && (
          <Block label={<label htmlFor="pay-amount">Amount to pay from your wallet</label>}>
            <div className="field-row">
              <input
                id="pay-amount" name="payAmount" className="text-input" inputMode="decimal" autoComplete="off"
                disabled={payBusy} value={payText} onChange={(e) => setPayText(e.target.value)}
              />
              <span className="pill token"><span className="token-dot" aria-hidden="true" />SOL</span>
            </div>
          </Block>
        )}
        <button className="action pay-button" disabled={payBusy || payMissing !== null}>
          {payBusy ? "Confirm in your wallet..." : !walletConnected ? "Connect wallet" : (payMissing ?? "Pay with wallet")}
        </button>
      </form>
    </>
  );
}
