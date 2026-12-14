// The Recovery Code of a transfer just created: shown once, with copy and download. If this page
// loses its data, the user pastes it in "Recover with a code" on this same page
// (RecoveryCodeForm.tsx) to refund the deposit to the wallet it came from.
// It is never logged by this page.
import { Block, CopyButton } from "./ui.tsx";

type Props = { transferId: string; code: string; amount: string; destination: string };

export function RecoveryCode({ transferId, code, amount, destination }: Props) {
  const download = () => {
    const text = `Invisible recovery code\n\n${code}\n\nTransfer ${transferId}: ${amount} SOL to ${destination}\n`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = `invisible-recovery-code-${transferId}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <Block label="Your Recovery Code" aside={<span className="badge" data-tone="wait">Shown only once</span>}>
      <code className="recovery-code">{code}</code>
      <div className="row">
        <CopyButton text={code} />
        <button type="button" className="pill" onClick={download}>Download</button>
      </div>
      <p className="help">
        Save it now. If this page loses your transfer, "Recover with a code" uses it to send your deposit back to the wallet you paid from, until the payout is locked.
      </p>
      <p className="help">It cannot send your SOL anywhere else. Do not share it: anyone with it can cancel your transfer.</p>
    </Block>
  );
}
