// The Recovery Code of a transfer just created: shown once, with copy and download. It lets the
// user refund the deposit to the sending wallet from the Invisible app if this page loses its data.
// It is never logged or sent anywhere by this page.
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
      <p><strong>Recovery Code</strong>: keep it. If this page loses its data, paste it in the Invisible app to refund your deposit to the sending wallet (possible until the payout starts). Shown once.</p>
      <code className="recovery-code">{code}</code>
      <div className="row">
        <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
        <button type="button" onClick={download}>Download</button>
      </div>
    </div>
  );
}
