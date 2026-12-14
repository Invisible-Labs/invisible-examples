// The app database: accounts, sessions and operations in one JSON file, rewritten atomically on
// every change. Enough for a demo on one process. Replace it with your own database.
//
// It never holds a Recovery Code or a status secret: those stay in the SDK's encrypted storage.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { PayoutWindow, TransferResult, TransferUpdate } from "@invisible-labs/sdk/transfer";

export type Account = {
  /** Random, never shown, never changed: this is the `userId` of every transfer of this person. */
  id: string;
  name: string;
  walletAddress: string;
  /** The simulated wallet key, encrypted (server/embeddedWallet.ts). */
  walletSecret: string;
  createdAtMs: number;
};

export type Session = { tokenHash: string; accountId: string; expiresAtMs: number };

/**
 * One payment signed by the user's wallet in the app. `signed`: it may still land.
 * `confirmed` / `failed`: the chain answered. `not_sent`: its blockhash expired, it can never land.
 */
export type Payment = {
  state: "signed" | "confirmed" | "failed" | "not_sent";
  signature: string;
  /** The signed transaction, kept to send the very same bytes again (never a second payment). */
  wireTransaction: string;
  lastValidBlockHeight: number;
};

/** What only a private operation has: the Invisible transfer behind it. */
export type PrivateLeg = {
  depositAddress: string;
  depositExpiresAtMs: number;
  payoutWindow: PayoutWindow;
  last: TransferUpdate | null;
  result: TransferResult | null;
  /** Deposit screen only: SOL was seen on the deposit address, so the request is hidden. */
  paymentSeen: boolean;
};

export type Operation = {
  /** The transfer id when private, a random id otherwise. */
  id: string;
  ownerId: string;
  /** Chosen by the page, one per click intent: a repeated request never creates a second operation. */
  requestId: string;
  kind: "deposit" | "withdraw";
  amountLamports: number;
  /** Where the SOL ends up: the user's wallet in the app (deposit) or the outside address (withdraw). */
  destination: string;
  createdAtMs: number;
  transfer: PrivateLeg | null;
  /** Withdrawals only: the payment made by the user's wallet in the app. */
  payment: Payment | null;
};

type Data = { accounts: Account[]; sessions: Session[]; operations: Operation[] };

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export class Store {
  readonly data: Data;
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true, mode: DIR_MODE });
    let text: string | null = null;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // A file that exists but cannot be parsed stops the start: never overwrite it with an empty one.
    this.data = text === null ? { accounts: [], sessions: [], operations: [] } : (JSON.parse(text) as Data);
  }

  /** On disk when it returns: a temporary file, flushed, renamed over the old one, folder flushed. */
  save(): void {
    const temporary = `${this.file}.tmp`;
    const handle = openSync(temporary, "w", FILE_MODE);
    try {
      writeSync(handle, JSON.stringify(this.data));
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, this.file);
    // The rename itself must survive a power cut: flush the folder too.
    const folder = openSync(dirname(this.file), "r");
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  }

  account(id: string): Account | undefined {
    return this.data.accounts.find((account) => account.id === id);
  }

  /** The owner's operation, or undefined: someone else's looks exactly like an unknown one. */
  operation(ownerId: string, id: string): Operation | undefined {
    return this.data.operations.find((operation) => operation.id === id && operation.ownerId === ownerId);
  }
}
