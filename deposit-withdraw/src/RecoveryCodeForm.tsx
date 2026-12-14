// Refund with a Recovery Code alone: works even if this app lost the transfer. The code is never
// logged, never put in a URL, and the field is cleared on submit.
import { useRef, useState, type FormEvent } from "react";
import { api, failureText } from "./api.ts";
import { Block } from "./ui.tsx";

export function RecoveryCodeForm() {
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
      setMessage((await api.refundByCode(recoveryCode)).message);
    } catch (error) {
      setMessage(failureText(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="stack recovery-form">
      <Block
        label={<label htmlFor="recoveryCode">Recovery Code</label>}
        help="Sends a deposit back to the wallet that paid it. Possible until the payout is locked."
      >
        <input id="recoveryCode" name="recoveryCode" className="text-input mono" placeholder="Paste your code" autoComplete="off" spellCheck={false} required />
      </Block>
      {message && <p role="status" className="refund-note">{message}</p>}
      <button className="action" disabled={busy}>{busy ? "Requesting..." : "Refund my deposit"}</button>
    </form>
  );
}
