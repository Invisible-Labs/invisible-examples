// Refund with a Recovery Code alone: works after this page lost its data (another browser, cleared
// storage). The code is never logged, never put in a URL, and the field is cleared after submit.
import { useRef, useState, type FormEvent } from "react";

type Props = { onRefund: (recoveryCode: string) => Promise<string> };

export function RecoveryCodeForm({ onRefund }: Props) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false); // guards against a double submit before the next render

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const recoveryCode = String(new FormData(form).get("recoveryCode") ?? "").trim();
    if (!recoveryCode) return;
    submitting.current = true;
    setBusy(true);
    setMessage(null);
    form.reset();
    try {
      setMessage(await onRefund(recoveryCode));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="recovery-form">
      <h2>Refund with a Recovery Code</h2>
      <p className="muted">
        Lost a transfer on this page? Paste its Recovery Code to send your deposit back to the wallet you paid from. Possible until the payout is locked.
      </p>
      <label>Recovery Code <input name="recoveryCode" autoComplete="off" spellCheck={false} required /></label>
      <button disabled={busy}>{busy ? "Requesting..." : "Refund my deposit"}</button>
      {message && <p role="status" className="refund-note">{message}</p>}
    </form>
  );
}
