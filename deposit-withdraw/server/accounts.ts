// Who is calling: the account behind a Privy access token.
//
// The browser signs in with Privy and sends its access token with every request. The server
// verifies it (server/privy.ts) and never trusts anything else the browser says about who it is.
//
// What matters for Invisible: `account.id` is the Privy user id, one private, stable value per
// person. It is the `userId` of every transfer of that person. Never the wallet address.
import { isAddress } from "@solana/kit";
import { errorLabel, refuse } from "./errors.ts";
import { InvalidAccessToken, type PrivyGateway } from "./privy.ts";
import type { Account, Store } from "./store.ts";

export class Accounts {
  private readonly store: Store;
  private readonly privy: PrivyGateway;
  /** First visits run one after the other: two requests of a new user make one account. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(store: Store, privy: PrivyGateway) {
    this.store = store;
    this.privy = privy;
  }

  /** The account of a valid access token. Created at the first request, once the user's wallet exists. */
  async byAccessToken(accessToken: string | undefined): Promise<Account> {
    if (!accessToken) throw refuse.signedOut();
    let userId: string;
    try {
      userId = await this.privy.verifyAccessToken(accessToken);
    } catch (error) {
      if (error instanceof InvalidAccessToken) throw refuse.signedOut();
      console.error(`sign-in check failed (${errorLabel(error)})`);
      throw refuse.signInDown();
    }
    return this.store.account(userId) ?? this.firstVisit(userId);
  }

  private firstVisit(userId: string): Promise<Account> {
    const run = async () => {
      const known = this.store.account(userId);
      if (known) return known;
      // The wallet address comes from Privy, server to server: the browser cannot choose it.
      const walletAddress = await this.privy.embeddedSolanaWallet(userId).catch((error: unknown) => {
        console.error(`wallet lookup failed (${errorLabel(error)})`);
        throw refuse.signInDown();
      });
      // Privy creates the wallet right after the first sign-in: the page asks again in a moment.
      if (walletAddress === null) throw refuse.walletNotReady();
      if (!isAddress(walletAddress)) throw refuse.signInDown();
      const account: Account = { id: userId, walletAddress, createdAtMs: Date.now() };
      this.store.data.accounts.push(account);
      this.store.save();
      return account;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }
}
