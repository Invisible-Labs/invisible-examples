// Demo sign-in: a name, no password. It exists so the example has accounts; server/accounts.ts
// says what to replace it with.
import { useState, type FormEvent } from "react";
import { Block } from "./ui.tsx";

const NAME_PATTERN = "[A-Za-z0-9_\\-]{1,32}";

export function SignIn({ busy, error, onSignIn }: { busy: boolean; error: string | null; onSignIn: (name: string) => void }) {
  const [name, setName] = useState("");
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() && !busy) onSignIn(name.trim());
  }
  return (
    <form onSubmit={onSubmit} className="stack sign-in">
      <Block label={<label htmlFor="name">Account name</label>} help="Demo sign-in: no password. A new name creates an account with its own wallet.">
        <input id="name" name="name" className="text-input" placeholder="alice" autoComplete="off" spellCheck={false} pattern={NAME_PATTERN} maxLength={32} value={name} onChange={(event) => setName(event.target.value)} />
      </Block>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="action" disabled={busy || name.trim() === ""}>{busy ? "Opening..." : "Continue"}</button>
    </form>
  );
}
