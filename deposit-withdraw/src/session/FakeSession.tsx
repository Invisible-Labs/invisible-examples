// FAKE sign-in and FAKE wallet, used only by `npm run start:fake` (the server then answers
// `environment: "fake"`). It plays Privy's part with the fake Privy of test/fakePrivy.ts: a name
// instead of an email, and an "Approve" box instead of Privy's confirmation screen. The page and
// the server around it run exactly as with Privy. Nothing here is safe for real SOL.
import { useRef, useState, type FormEvent } from "react";
import type { SessionProps, WalletSession } from "./types.ts";

const STORAGE_KEY = "fake-privy-session";
const NAME_PATTERN = "[A-Za-z0-9_\\-]{1,32}";
const REFUSED_TEXT = "The fake sign-in refused this name. Use 1 to 32 letters, digits, - or _.";

type Signed = { accessToken: string };
type Approval = { resolve: (approved: boolean) => void };

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error("fake Privy refused");
  return (await response.json()) as T;
}

function stored(): Signed | null {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Signed | null;
  } catch {
    return null;
  }
}

export default function FakeSession({ children }: SessionProps) {
  const [signed, setSigned] = useState<Signed | null>(stored);
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const current = useRef(signed);
  current.current = signed;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      const next = { accessToken: (await post<Signed>("/fake-privy/sign-in", { name: name.trim() })).accessToken };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setSigned(next);
      setAsking(false);
      setName("");
      setError(null);
    } catch {
      setError(REFUSED_TEXT);
    }
  }
  const answer = (approved: boolean) => {
    approval?.resolve(approved);
    setApproval(null);
  };

  const session: WalletSession = {
    ready: true,
    signedIn: signed !== null,
    signIn: () => setAsking(true),
    async signOut() {
      localStorage.removeItem(STORAGE_KEY);
      setSigned(null);
    },
    getAccessToken: async () => current.current?.accessToken ?? null,
    ensureWallet: async () => undefined, // the fake creates it at sign-in
    async signTransaction(_walletAddress, transaction) {
      const approved = await new Promise<boolean>((resolve) => setApproval({ resolve }));
      if (!approved) throw new Error("refused in the fake wallet");
      const { signedTransaction } = await post<{ signedTransaction: string }>("/fake-privy/sign", {
        accessToken: current.current?.accessToken, transaction: btoa(String.fromCharCode(...transaction)),
      });
      return Uint8Array.from(atob(signedTransaction), (character) => character.charCodeAt(0));
    },
  };

  return (
    <>
      {children(session)}
      {asking && (
        <div className="overlay">
          <form className="card stack fake-privy" role="dialog" aria-modal="true" aria-labelledby="fake-sign-in-title" onSubmit={onSubmit}>
            <h2 id="fake-sign-in-title">Fake sign-in</h2>
            <p className="help">In real mode this is Privy's sign-in screen (email or social). Here any name signs in, and a new name gets a new fake wallet.</p>
            <input id="fake-name" name="name" className="text-input" placeholder="alice" aria-label="Name" autoComplete="off" spellCheck={false} autoFocus pattern={NAME_PATTERN} maxLength={32} value={name} onChange={(event) => setName(event.target.value)} />
            {error && <p role="alert" className="error">{error}</p>}
            <button className="action" disabled={name.trim() === ""}>Continue</button>
            <button type="button" className="action secondary" onClick={() => setAsking(false)}>Cancel</button>
          </form>
        </div>
      )}
      {approval && (
        <div className="overlay">
          <div className="card stack fake-privy" role="dialog" aria-modal="true" aria-labelledby="fake-approve-title">
            <h2 id="fake-approve-title">Fake wallet</h2>
            <p className="help">In real mode this is Privy's confirmation screen: the user checks the payment, then the embedded wallet signs it. This page never sees the key.</p>
            <button type="button" className="action approve" autoFocus onClick={() => answer(true)}>Approve</button>
            <button type="button" className="action secondary reject" onClick={() => answer(false)}>Reject</button>
          </div>
        </div>
      )}
    </>
  );
}
