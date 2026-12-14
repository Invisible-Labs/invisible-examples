// =================================================================================================
// DEMO SIGN-IN. REPLACE THIS FILE WITH YOUR OWN AUTHENTICATION.
//
// A name and no password: typing a name opens that account, for anyone. It only exists so the
// example has several users, each with a stable id and a wallet. This is why the server refuses to
// listen anywhere but on this machine (server/config.ts).
//
// What matters for Invisible and must survive your replacement: `account.id` is one private,
// stable value per person. It is the `userId` of every transfer of that person.
// =================================================================================================
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { EmbeddedWallets } from "./embeddedWallet.ts";
import { refuse } from "./errors.ts";
import type { Account, Store } from "./store.ts";

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const TOKEN_BYTES = 32;
export const SESSION_MS = 7 * 24 * 60 * 60 * 1_000;

/** Only the hash of a session token is stored: a copy of the data file opens no session. */
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export class Accounts {
  private readonly store: Store;
  private readonly wallets: EmbeddedWallets;
  /** Sign-ins run one after the other: two requests with a new name make one account. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(store: Store, wallets: EmbeddedWallets) {
    this.store = store;
    this.wallets = wallets;
  }

  signIn(name: unknown): Promise<{ account: Account; token: string }> {
    const run = async () => {
      if (typeof name !== "string" || !NAME_PATTERN.test(name)) throw refuse.badName();
      const { data } = this.store;
      let account = data.accounts.find((candidate) => candidate.name === name);
      if (!account) {
        const id = randomUUID(); // random: never a name, an email or a wallet address
        const wallet = await this.wallets.create(id);
        account = { id, name, walletAddress: wallet.address, walletSecret: wallet.walletSecret, createdAtMs: Date.now() };
        data.accounts.push(account);
      }
      const token = randomBytes(TOKEN_BYTES).toString("base64url");
      data.sessions = data.sessions.filter((session) => session.expiresAtMs > Date.now());
      data.sessions.push({ tokenHash: hashToken(token), accountId: account.id, expiresAtMs: Date.now() + SESSION_MS });
      this.store.save();
      return { account, token };
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  bySession(token: string | undefined): Account | undefined {
    if (!token) return undefined;
    const tokenHash = hashToken(token);
    const session = this.store.data.sessions.find((candidate) => candidate.tokenHash === tokenHash && candidate.expiresAtMs > Date.now());
    return session && this.store.account(session.accountId);
  }

  signOut(token: string | undefined): void {
    if (!token) return;
    const tokenHash = hashToken(token);
    this.store.data.sessions = this.store.data.sessions.filter((session) => session.tokenHash !== tokenHash);
    this.store.save();
  }
}
