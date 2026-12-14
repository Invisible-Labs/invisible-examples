// Signed out: one button that opens Privy's sign-in screen. Privy creates the user's Solana
// wallet at the first sign-in; this page and the server never hold its key.
import { Block } from "./ui.tsx";

export function SignIn({ error, onSignIn }: { error: string | null; onSignIn: () => void }) {
  return (
    <div className="stack sign-in">
      <Block label="Your account" help="Sign in with Privy: your email or a social account. A Solana wallet is created for you. You approve every payment it makes.">
        <p className="phase">Deposit and withdraw SOL, privately when you choose to.</p>
      </Block>
      {error && <p role="alert" className="error">{error}</p>}
      <button type="button" className="action sign-in-button" onClick={onSignIn}>Sign in</button>
    </div>
  );
}
