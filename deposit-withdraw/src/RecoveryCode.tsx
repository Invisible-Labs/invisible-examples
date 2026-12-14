// The Recovery Code of a transfer just created: shown until the page reloads, with copy and
// download. The server answers it once and this page keeps it in memory only: never in storage,
// never in a URL, never logged.
import { Block, CopyButton } from "./ui.tsx";

type Props = { transferId: string; code: string; summary: string; refundTo: string };

export function RecoveryCode({ transferId, code, summary, refundTo }: Props) {
  const download = () => {
    const text = `Invisible recovery code\n\n${code}\n\nTransfer ${transferId}: ${summary}\n`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = `invisible-recovery-code-${transferId}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <Block label="Your Recovery Code" aside={<span className="badge" data-tone="wait">Save it now</span>}>
      <code className="recovery-code">{code}</code>
      <div className="row">
        <CopyButton text={code} />
        <button type="button" className="pill" onClick={download}>Download</button>
      </div>
      <p className="help">
        Not shown again after a reload. In "Recover with a code", it refunds this transfer to {refundTo}, until the payout is locked. Do not share it.
      </p>
    </Block>
  );
}
