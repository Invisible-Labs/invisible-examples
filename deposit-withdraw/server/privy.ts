// The only server file that talks to Privy (https://docs.privy.io). The rest of the server uses
// this small interface, so tests replace it with a fake (test/fakePrivy.ts) and need no Privy app.
//
// Privy does two things for this app, and the server trusts it for exactly these:
//   - sign-in: the browser gets an access token from Privy; this server verifies it on every request;
//   - the user's wallet: an embedded Solana wallet created by Privy for each user. Its key never
//     reaches this server or the page: the user signs in Privy's own confirmation screen.
import { InvalidAuthTokenError, isEmbeddedWalletLinkedAccount, PrivyClient } from "@privy-io/node";

const SOLANA = "solana";
/** What the library says when the token itself is fine but could not be checked (key not fetched, bad key). */
const NOT_VERIFIED_MESSAGE = "Failed to verify authentication token";

/** The token is missing, expired, or was not issued by Privy for this app. */
export class InvalidAccessToken extends Error {}

export type PrivySettings = {
  appId: string;
  appSecret: string;
  /** Optional: the app's verification key from the dashboard, to verify tokens with no network call. */
  verificationKey: string | undefined;
  /** Tests only: another Privy API address. */
  apiUrl?: string;
};

export interface PrivyGateway {
  /** The Privy user id (`did:privy:...`) a valid access token was issued for. */
  verifyAccessToken(accessToken: string): Promise<string>;
  /** The address of the user's embedded Solana wallet, read from Privy. Null: not created yet. */
  embeddedSolanaWallet(userId: string): Promise<string | null>;
}

export function connectPrivy({ appId, appSecret, verificationKey, apiUrl }: PrivySettings): PrivyGateway {
  const privy = new PrivyClient({
    appId, appSecret,
    ...(verificationKey !== undefined && { jwtVerificationKey: verificationKey }),
    ...(apiUrl !== undefined && { apiUrl }),
  });
  return {
    async verifyAccessToken(accessToken) {
      try {
        // Checks the signature (ES256), the issuer, the expiry, and that the token is for this app.
        return (await privy.utils().auth().verifyAccessToken(accessToken)).user_id;
      } catch (error) {
        if (!(error instanceof InvalidAuthTokenError)) throw error;
        // A wrong signature and an unreachable Privy look the same here. Either way the token is
        // refused; the line below tells the operator when it may be the second.
        if (error.message === NOT_VERIFIED_MESSAGE) console.warn("An access token could not be verified (wrong signature, or Privy's keys could not be fetched). Set PRIVY_VERIFICATION_KEY to verify without a network call.");
        throw new InvalidAccessToken();
      }
    },
    async embeddedSolanaWallet(userId) {
      const user = await privy.users()._get(userId);
      // Only the user's embedded Privy wallet: never an outside wallet the user linked.
      const wallets = user.linked_accounts
        .filter(isEmbeddedWalletLinkedAccount)
        .filter((wallet) => wallet.chain_type === SOLANA)
        .sort((one, other) => one.wallet_index - other.wallet_index);
      return wallets[0]?.address ?? null;
    },
  };
}
