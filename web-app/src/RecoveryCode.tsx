// The Recovery Code of a transfer just created: shown until the page reloads, with copy and download. If this page
// loses its data, the user pastes it in "Recover with a code" on this same page
// (RecoveryCodeForm.tsx) to refund the deposit to the wallet it came from.
// It is never logged by this page.
import { Block, CopyButton } from "./ui.tsx";

/** `amount`: the accepted range until a deposit is credited, then the amount received. */
type Props = { transferId: string; code: string; amount: string; destination: string };

export function RecoveryCode({ transferId, code, amount, destination }: Props) {
  const download = () => {
    const text = `Invisible recovery code\n\n${code}\n\nTransfer ${transferId} to ${destination}\nAmount: ${amount}\n`;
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
        Not shown again after a reload. In "Recover with a code", it refunds your deposit to the wallet you paid from, until the payout is locked. Do not share it.
      </p>
    </Block>
  );
}
