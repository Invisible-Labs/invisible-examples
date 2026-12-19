// FAKE sign-in and FAKE wallet, used only by `npm run start:fake` (the server then answers
// `environment: "fake"`). It plays Privy's part with the fake Privy of test/fakePrivy.ts: the page
// signs in by itself with a generated name (one fake wallet per browser, kept across reloads), and
// an "Approve" box stands in for Privy's confirmation screen. In the demo (`npm run start:fake`)
// that box approves by itself after a moment, and deposits get paid by themselves, so a deposit
// or a withdrawal plays to the end with no click. "Sign out" gives a new fake wallet. The page and
// the server around it run exactly as with Privy. Nothing here is safe for real SOL.
import { useEffect, useRef, useState } from "react";
import type { SessionProps, WalletSession } from "./types.ts";

const STORAGE_KEY = "fake-privy-session";
/** A generated name, accepted by the fake Privy (1 to 32 letters, digits, - or _). */
const NAME_PREFIX = "demo-";
const NAME_RANDOM_BYTES = 6;
const newName = () => NAME_PREFIX + Array.from(crypto.getRandomValues(new Uint8Array(NAME_RANDOM_BYTES)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The demo: how long the fake confirmation stays on screen before it approves by itself. */
const DEMO_APPROVE_AFTER_MS = 1_500;
const DEMO_APPROVING_TEXT = "Demo: approving by itself...";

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
  /** The automatic sign-in failed (fake server unreachable): "Sign in" tries again. */
  const [failed, setFailed] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const current = useRef(signed);
  current.current = signed;
  const signingIn = useRef(false);
  /** The fake server plays the demo by itself (off for scripted tests). */
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    post<{ auto: boolean }>("/fake-privy/demo", {}).then(({ auto }) => setDemo(auto), () => setDemo(false));
  }, []);
  // The demo approves by itself, after the box was on screen for a moment.
  useEffect(() => {
    if (!demo || !approval) return;
    const timer = setTimeout(() => answer(true), DEMO_APPROVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [demo, approval]);

  async function signIn() {
    if (signingIn.current) return;
    signingIn.current = true;
    try {
      const next = { accessToken: (await post<Signed>("/fake-privy/sign-in", { name: newName() })).accessToken };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setSigned(next);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      signingIn.current = false;
    }
  }
  // Nobody signed in: sign in at once, no screen to go through.
  useEffect(() => {
    if (!signed && !failed) void signIn();
  }, [signed, failed]);
  const answer = (approved: boolean) => {
    approval?.resolve(approved);
    setApproval(null);
  };

  const session: WalletSession = {
    ready: signed !== null || failed,
    signedIn: signed !== null,
    signIn: () => void signIn(),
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
    ...(demo && {
      demoDeposit: () => void post("/fake-privy/demo-deposit", { accessToken: current.current?.accessToken }).catch(() => undefined),
    }),
  };

  return (
    <>
      {children(session)}
      {approval && (
        <div className="overlay">
          <div className="card stack fake-privy" role="dialog" aria-modal="true" aria-labelledby="fake-approve-title">
            <h2 id="fake-approve-title">Fake wallet</h2>
            <p className="help">In real mode this is Privy's confirmation screen: the user checks the payment, then the embedded wallet signs it. This page never sees the key.</p>
            {demo && <p className="help demo-approving" role="status">{DEMO_APPROVING_TEXT}</p>}
            <button type="button" className="action approve" autoFocus onClick={() => answer(true)}>Approve</button>
            <button type="button" className="action secondary reject" onClick={() => answer(false)}>Reject</button>
          </div>
        </div>
      )}
    </>
  );
}
