// What the page needs from the sign-in and wallet provider, and nothing more. Two things give
// it: Privy (PrivySession.tsx) and, for `npm run start:fake` only, a fake (FakeSession.tsx).
import type { ReactNode } from "react";

/** The wallet the server knows for this user is not connected in this browser (yet). */
export class WalletUnavailable extends Error {}

export type WalletSession = {
  /** False while the provider is still finding out whether someone is signed in. */
  ready: boolean;
  signedIn: boolean;
  /** Opens the provider's sign-in screen. */
  signIn: () => void;
  signOut: () => Promise<void>;
  /** The access token the server verifies on every request. Null: signed out. */
  getAccessToken: () => Promise<string | null>;
  /** Creates the user's embedded Solana wallet if the provider has not done it yet. */
  ensureWallet: () => Promise<void>;
  /**
   * The user's embedded wallet signs this transaction, after the user confirmed it in the
   * provider's own screen. Rejects when the user refuses or the wallet is not available.
   * The key never reaches this page: only the signed transaction comes back.
   */
  signTransaction: (walletAddress: string, transaction: Uint8Array) => Promise<Uint8Array>;
  /**
   * Fake mode demo only (absent with Privy): an imaginary outside wallet pays the user's wallet a
   * few seconds from now, as if the user had sent SOL to the address on screen.
   */
  demoDeposit?: () => void;
};

export type SessionProps = { children: (session: WalletSession) => ReactNode };
