// The Recovery Code of a transfer just created: shown once, with copy and download. If this page
// loses its data, the user pastes it in the Recovery Code form of this same page
// (RecoveryCodeForm.tsx) to refund the deposit to the wallet it came from.
// It is never logged by this page.
import { useState } from "react";

type Props = { transferId: string; code: string; amount: string; destination: string };
const COPIED_LABEL_MS = 2_000;

export function RecoveryCode({ transferId, code, amount, destination }: Props) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_LABEL_MS);
    });
  const download = () => {
    const text = `Invisible recovery code\n\n${code}\n\nTransfer ${transferId}: ${amount} SOL to ${destination}\n`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = `invisible-recovery-code-${transferId}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <div className="recovery">
      <p><strong>Your Recovery Code.</strong> Save it now. It is shown only once.</p>
      <p className="muted">
        If this page loses your transfer, paste this code in "Refund with a Recovery Code" below to get your deposit back to the wallet you paid from, until its payout is locked. After that, a refund is no longer possible.
      </p>
      <p className="muted">It cannot send your SOL anywhere else. Do not share it: anyone with it can cancel your transfer.</p>
      <code className="recovery-code">{code}</code>
      <div className="row">
        <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
        <button type="button" onClick={download}>Download</button>
      </div>
    </div>
  );
}
