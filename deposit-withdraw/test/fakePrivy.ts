// A fake Privy for tests and for `npm run start:fake`: no Privy app, no network.
//
// It stands in for Privy at both edges and nowhere else:
//   - behind server/privy.ts: it "verifies" its own access tokens and reports each user's wallet;
//   - behind src/session/: POST /fake-privy/sign-in and /fake-privy/sign play the browser side
//     (sign-in, and the wallet that signs what the page hands it).
// The server under test is the real one: it checks every signature exactly as with real Privy.
//
// Each fake user's wallet key is derived from the user's name. Never use any of this with real SOL.
import { createHash } from "node:crypto";
import { createKeyPairSignerFromPrivateKeyBytes, getTransactionDecoder, getTransactionEncoder, signBytes, type KeyPairSigner } from "@solana/kit";
import { InvalidAccessToken, type PrivyGateway } from "../server/privy.ts";

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const TOKEN_PREFIX = "fake-privy.";
const USER_ID_PREFIX = "did:privy:fake-";
const BASE64 = "base64";

export class FakePrivyError extends Error {}

export class FakePrivy {
  /** Users whose embedded wallet "is not created yet", by name. */
  readonly withoutWallet = new Set<string>();
  /** Privy's API does not answer: no wallet lookup. */
  down = false;
  /** How many times the wallet signed something. */
  signatures = 0;

  signIn(name: unknown): { accessToken: string; userId: string } {
    if (typeof name !== "string" || !NAME_PATTERN.test(name)) throw new FakePrivyError("Use 1 to 32 letters, digits, - or _.");
    return { accessToken: `${TOKEN_PREFIX}${name}`, userId: `${USER_ID_PREFIX}${name}` };
  }

  private userOf(accessToken: unknown): string {
    const name = typeof accessToken === "string" && accessToken.startsWith(TOKEN_PREFIX) ? accessToken.slice(TOKEN_PREFIX.length) : "";
    if (!NAME_PATTERN.test(name)) throw new InvalidAccessToken();
    return `${USER_ID_PREFIX}${name}`;
  }

  private wallet(userId: string): Promise<KeyPairSigner> {
    return createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update(`fake-privy-wallet:${userId}`).digest());
  }

  async walletAddress(accessToken: string): Promise<string> {
    return (await this.wallet(this.userOf(accessToken))).address;
  }

  /** The wallet: signs the transaction it is handed (base64), whatever it says, like a real one. */
  async sign(accessToken: unknown, transaction: unknown): Promise<string> {
    const signer = await this.wallet(this.userOf(accessToken));
    if (typeof transaction !== "string") throw new FakePrivyError("no transaction");
    const { messageBytes } = getTransactionDecoder().decode(Buffer.from(transaction, BASE64));
    const signature = await signBytes(signer.keyPair.privateKey, messageBytes);
    this.signatures++;
    return Buffer.from(getTransactionEncoder().encode({ messageBytes, signatures: { [signer.address]: signature } } as never)).toString(BASE64);
  }

  /** What server/privy.ts gives the server. */
  readonly gateway: PrivyGateway = {
    verifyAccessToken: async (accessToken) => this.userOf(accessToken), // verified locally, as with the real library
    embeddedSolanaWallet: async (userId) => {
      if (this.down) throw new Error("fake Privy is down");
      if (this.withoutWallet.has(userId.slice(USER_ID_PREFIX.length))) return null;
      return (await this.wallet(userId)).address;
    },
  };

  /** The browser side, served next to the fake Solana RPC (fakes.ts `listen`). */
  readonly routes = {
    "/fake-privy/sign-in": async ({ name }: Record<string, unknown>) => {
      const { accessToken } = this.signIn(name);
      return { accessToken, walletAddress: await this.walletAddress(accessToken) };
    },
    "/fake-privy/sign": async ({ accessToken, transaction }: Record<string, unknown>) => ({ signedTransaction: await this.sign(accessToken, transaction) }),
  };
}
