// The open deposit: exact amount, address, a Solana Pay QR code for mobile wallets, and a
// one-click payment from the connected wallet. Both disappear once a deposit sent now could land
// too late (depositWindowRemainingMs keeps a 5 min margin before the deadline).
import { depositWindowRemainingMs, type Transfer } from "@invisible-labs/sdk/transfer";
import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import { lamportsToSolString, solanaPayUri } from "./solanaPay.ts";

type Props = {
  transfer: Pick<Transfer, "depositAddress" | "amountLamports" | "depositExpiresAtMs">;
  paidWith?: string;
  onPay: () => void;
};

export function DepositRequest({ transfer, paidWith, onPay }: Props) {
  // Last moment a deposit may be sent; the SDK keeps a safety margin before the real deadline.
  const [sendBeforeMs] = useState(() => Date.now() + depositWindowRemainingMs(transfer.depositExpiresAtMs));
  const [open, setOpen] = useState(() => depositWindowRemainingMs(transfer.depositExpiresAtMs) > 0);
  useEffect(() => {
    const remaining = depositWindowRemainingMs(transfer.depositExpiresAtMs);
    if (remaining <= 0) return setOpen(false);
    const timer = setTimeout(() => setOpen(false), remaining);
    return () => clearTimeout(timer);
  }, [transfer.depositExpiresAtMs]);

  const amount = lamportsToSolString(transfer.amountLamports);
  if (paidWith) return <p>Deposit sent: <code>{paidWith}</code></p>;
  if (!open) {
    return <p className="closed">Deposit window closed: do not send anything to this address. Create a new transfer.</p>;
  }
  const uri = solanaPayUri(transfer.depositAddress, transfer.amountLamports);
  const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`;
  return (
    <>
      <p>Send exactly <strong>{amount} SOL</strong> to <code>{transfer.depositAddress}</code></p>
      <p className="muted">
        Send before {new Date(sendBeforeMs).toLocaleTimeString()}. Any other amount or a late deposit is not credited; a refund goes back to the sending wallet.
      </p>
      <div className="pay">
        <img className="qr" src={qr} alt={`Solana Pay QR code: ${uri}`} data-uri={uri} width={180} height={180} />
        <div>
          <p className="muted">Scan with a mobile wallet, or pay from the connected wallet:</p>
          <button onClick={onPay}>Pay with wallet</button>
        </div>
      </div>
    </>
  );
}
