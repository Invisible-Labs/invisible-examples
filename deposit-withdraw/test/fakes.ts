// A scripted world for tests and for `npm run start:fake`: no network, no SOL.
//
//   FakeWorld.transfers   stands in for the Invisible SDK behind server/privateTransfers.ts
//   FakeWorld.listen()    a JSON-RPC server that stands in for a Solana RPC endpoint. It decodes
//                         every transaction it receives, checks its signature, and keeps balances.
//
// The server under test is the real one: only these two edges and Privy (fakePrivy.ts) are replaced.
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AttestationError, CommandError, PolicyValidationError, TransportError } from "@invisible-labs/sdk";
import { MAX_ENTRY_AMOUNT_LAMPORTS, MIN_ENTRY_AMOUNT_LAMPORTS, type Transfer, type TransferRecord, type TransferResult, type TransferUpdate } from "@invisible-labs/sdk/transfer";
import { generateKeyPairSigner, getAddressEncoder, getBase58Decoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import type { PrivateTransfers } from "../server/privateTransfers.ts";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const SYSTEM_TRANSFER_INDEX = 2;
const FEE_LAMPORTS = 5_000;
const DEPOSIT_WINDOW_MS = 15 * 60_000;
const BLOCKHASH_LIFETIME_BLOCKS = 150;
const RECOVERY_CODE_PATTERN = /^[0-9a-f]{64}$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PREFLIGHT_FAILURE = -32002;
/** What a fake payout keeps back, so "received" differs from "sent" as on Mainnet. */
export const FAKE_COST_LAMPORTS = 10_000_000;
/** Fake mode for people: what the imaginary outside wallet sends, any amount in the range. */
export const AUTO_DEPOSIT_LAMPORTS = 2_500_000_000;
/** Fake mode for people: the outside wallet pays a few seconds after the address is shown. */
const AUTO_PAY_AFTER_MS = 3_500;
/**
 * Fake mode for people: after the payment, ~10 s waiting for a match (the longest step), then the
 * payout is locked, half sent, then all sent.
 */
const AUTO_LOCK_AFTER_MS = 10_000;
const AUTO_HALF_PAID_AFTER_MS = 12_000;
const AUTO_PAID_AFTER_MS = 14_000;
const AUTO_PAYOUT_WINDOW_MS = 10_000;
const AUTO_REFUND_AFTER_MS = 4_000;

/** Real SDK errors, to exercise the error-to-sentence mapping. */
export const FAKE_ERRORS = {
  full: () => new CommandError("REJECTED_RESOURCE_CAP", "capacity full 1500000000"),
  busy: () => new CommandError("RETRYABLE_BUSY", "busy", { coordinatorCode: "ERR_PRESEAL_ADMISSION_BUSY" }),
  refundRefused: () => new CommandError("REJECTED_STATE", "refused", { coordinatorCode: "ERR_INTERNAL" }),
  badCode: () => new PolicyValidationError("INVALID_WITHDRAWAL_PLAN", "recoveryCode must be 64 hex characters"),
  badDestination: () => new PolicyValidationError("INVALID_DESTINATION_ADDRESS", "destination address must be base58"),
  oldSdk: () => new AttestationError("NOISE_BINDING_MISMATCH", "binding mismatch"),
  offline: () => new TransportError("CONNECTION_LOST", "socket closed"),
  weird: () => ({ some: "object" }),
} as const;
export type FakeErrorName = keyof typeof FAKE_ERRORS;

/** Extra JSON routes served next to the fake RPC: POST a body, get the answer. A throw answers 400. */
export type Routes = Record<string, (body: Record<string, never>) => unknown>;
const HTTP = { ok: 200, badRequest: 400, forbidden: 403 } as const;

/** `received`: the credited deposit, null until the first single in-range, in-time payment lands. */
type FakeTransfer = { transfer: Transfer; userId: string; last: TransferUpdate | null; result: TransferResult | null; payer: string | null; received: number | null };
export type ChainSend = { signature: string; from: string; to: string; lamports: number; instructions: number };
type Saved = { transfers: FakeTransfer[]; balances: [string, number][]; signatures: [string, { err: unknown; confirmationStatus?: string }][]; sends: ChainSend[]; height: number; created: number };

export class FakeWorld {
  /** Every call made through the SDK boundary, in order. */
  readonly calls: { name: string; input?: unknown }[] = [];
  /** Every transaction the fake chain accepted. */
  sends: ChainSend[] = [];
  createDelayMs = 0;
  /** Thrown by the next call of that name, once. */
  failNext: Partial<Record<"create" | "refund" | "wait", FakeErrorName>> = {};
  /**
   * RPC behaviour: "refuse" answers HTTP 403, "drop" accepts transactions and loses them, "fail"
   * lands them with an error at `failedConfirmation`.
   */
  rpcMode: "ok" | "refuse" | "drop" | "fail" = "ok";
  failedConfirmation: "processed" | "confirmed" = "confirmed";
  depositWindowMs = DEPOSIT_WINDOW_MS;
  /** Fake mode for people: new wallets hold SOL, deposits get paid and transfers finish by themselves. */
  auto = false;
  height = 1_000;

  private items = new Map<string, FakeTransfer>();
  private balances = new Map<string, number>();
  private signatures = new Map<string, { err: unknown; confirmationStatus?: string }>();
  private waiters = new Map<string, Set<{ onUpdate: (update: TransferUpdate) => void; resolve: (result: TransferResult) => void; reject: (error: unknown) => void }>>();
  private created = 0;
  private readonly file: string | undefined;
  private server: Server | undefined;

  /** With a file, the world survives a restart of the process, as Mainnet does. */
  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
      this.items = new Map(saved.transfers.map((item) => [item.transfer.transferId, item]));
      this.balances = new Map(saved.balances);
      this.signatures = new Map(saved.signatures);
      this.sends = saved.sends;
      this.height = saved.height;
      this.created = saved.created;
    } catch {
      // First start: an empty world.
    }
  }

  private save(): void {
    if (!this.file) return;
    const saved: Saved = {
      transfers: [...this.items.values()], balances: [...this.balances], signatures: [...this.signatures],
      sends: this.sends, height: this.height, created: this.created,
    };
    writeFileSync(this.file, JSON.stringify(saved));
  }

  // ---------------------------------------------------------------------------------------------
  // The SDK boundary
  // ---------------------------------------------------------------------------------------------

  readonly transfers: PrivateTransfers = {
    create: async (input) => {
      this.calls.push({ name: "create", input });
      if (this.createDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.createDelayMs));
      this.throwScripted("create");
      const transferId = `fake-${++this.created}`;
      // As the SDK: the request carries no amount, only the accepted range.
      const transfer: Transfer = {
        transferId,
        depositAddress: (await generateKeyPairSigner()).address,
        minDepositLamports: MIN_ENTRY_AMOUNT_LAMPORTS,
        maxDepositLamports: MAX_ENTRY_AMOUNT_LAMPORTS,
        depositExpiresAtMs: Date.now() + this.depositWindowMs,
        destination: input.destination,
        payoutWindow: input.payoutWindow ?? "instant",
        recoveryCode: randomBytes(32).toString("hex"),
        statusSecret: randomBytes(32).toString("hex"),
        metadata: input.metadata ?? {},
        createdAtMs: Date.now(),
      };
      this.items.set(transferId, { transfer, userId: input.userId, last: null, result: null, payer: null, received: null });
      this.save();
      if (this.auto) this.autoPayDeposit(transferId);
      return transfer;
    },
    wait: (transferId, onUpdate) => {
      this.calls.push({ name: "wait", input: transferId });
      try {
        this.throwScripted("wait");
      } catch (error) {
        return Promise.reject(error);
      }
      const item = this.items.get(transferId);
      if (!item) return Promise.reject(FAKE_ERRORS.offline());
      if (item.result) return Promise.resolve(item.result);
      if (item.last) onUpdate(item.last);
      return new Promise((resolve, reject) => {
        const set = this.waiters.get(transferId) ?? new Set();
        set.add({ onUpdate, resolve, reject });
        this.waiters.set(transferId, set);
      });
    },
    refund: async (transferId) => {
      this.calls.push({ name: "refund", input: transferId });
      this.throwScripted("refund");
      return this.acceptRefund(this.items.get(transferId), true);
    },
    refundByCode: async (recoveryCode) => {
      this.calls.push({ name: "refundByCode" }); // the code itself is never recorded
      this.throwScripted("refund");
      if (!RECOVERY_CODE_PATTERN.test(recoveryCode)) throw FAKE_ERRORS.badCode();
      const item = [...this.items.values()].find((candidate) => candidate.transfer.recoveryCode === recoveryCode);
      return this.acceptRefund(item, item !== undefined);
    },
    listActive: async () =>
      [...this.items.values()]
        .filter((item) => !item.result)
        .map(({ transfer: { recoveryCode: _code, statusSecret: _secret, ...transfer }, last, result }): TransferRecord => ({ transfer, last, result })),
    close: async () => {
      for (const set of this.waiters.values()) for (const waiter of set) waiter.reject(FAKE_ERRORS.offline());
      this.waiters.clear();
    },
  };

  private throwScripted(name: "create" | "refund" | "wait"): void {
    const scripted = this.failNext[name];
    if (!scripted) return;
    delete this.failNext[name];
    throw FAKE_ERRORS[scripted]();
  }

  private acceptRefund(item: FakeTransfer | undefined, tracked: boolean) {
    if (!item || item.result || !item.last?.refundable) throw FAKE_ERRORS.refundRefused();
    this.advance(item.transfer.transferId, { phase: "refunding", refundable: false });
    if (this.auto) setTimeout(() => this.finish(item.transfer.transferId, "refunded"), AUTO_REFUND_AFTER_MS).unref();
    return { transferId: item.transfer.transferId, amountLamports: item.received ?? 0, tracked };
  }

  // ---------------------------------------------------------------------------------------------
  // Script controls
  // ---------------------------------------------------------------------------------------------

  transfer(transferId: string): FakeTransfer | undefined {
    return this.items.get(transferId);
  }

  /** A progress update, as the coordinator would push it. */
  advance(transferId: string, patch: Partial<TransferUpdate>): void {
    const item = this.items.get(transferId);
    if (!item || item.result) return;
    item.last = { transferId, phase: "processing", refundable: false, receivedLamports: item.received ?? 0, paidLamports: 0, payoutDeadlineMs: null, ...item.last, ...patch };
    this.save();
    for (const waiter of this.waiters.get(transferId) ?? []) waiter.onUpdate(item.last);
  }

  /**
   * An outcome. `paid` credits the destination on the fake chain with the amount received minus a
   * cost, `refunded` the wallet that paid. Both need a credited deposit, as on Mainnet.
   */
  finish(transferId: string, outcome: TransferResult["outcome"]): void {
    const item = this.items.get(transferId);
    if (!item || item.result) return;
    const { destination } = item.transfer;
    const received = item.received;
    if ((outcome === "paid" || outcome === "refunded") && received === null) throw new Error(`fake: ${outcome} without a credited deposit`);
    let result: TransferResult;
    if (outcome === "paid") {
      const paidLamports = received! - FAKE_COST_LAMPORTS;
      this.credit(destination, paidLamports);
      result = {
        transferId, outcome, payouts: [{ signature: `fake-payout-${transferId}`, lamports: paidLamports }],
        receivedLamports: received!, paidLamports, feeLamports: FAKE_COST_LAMPORTS,
      };
    } else if (outcome === "refunded") {
      const refundedLamports = received! - FEE_LAMPORTS;
      if (item.payer) this.credit(item.payer, refundedLamports);
      result = { transferId, outcome, signature: `fake-refund-${transferId}`, refundedLamports };
    } else {
      result = { transferId, outcome };
    }
    item.result = result;
    this.save();
    for (const waiter of this.waiters.get(transferId) ?? []) waiter.resolve(result);
    this.waiters.delete(transferId);
  }

  /** An outside wallet pays a deposit address (the user's own wallet, outside the app). */
  payFromOutside(depositAddress: string, lamports: number, from = "OutsideWa11et1111111111111111111111111111111"): void {
    this.credit(depositAddress, lamports);
    this.onTransfer(from, depositAddress, lamports);
    this.save();
  }

  /** The cluster settles on every failed transaction seen so far. */
  confirmFailures(): void {
    for (const status of this.signatures.values()) if (status.err !== null) status.confirmationStatus = "confirmed";
  }

  setBalance(address: string, lamports: number): void {
    this.balances.set(address, lamports);
    this.save();
  }

  balance(address: string): number {
    return this.balances.get(address) ?? 0;
  }

  private credit(address: string, lamports: number): void {
    this.balances.set(address, this.balance(address) + lamports);
  }

  /**
   * The coordinator sees a payment on a deposit address. Only the first single payment inside the
   * range, in time, is credited and fixes the amount. Another amount, a second payment, or a late
   * one is not credited: the SOL stays on the address and nothing moves forward.
   */
  private onTransfer(from: string, to: string, lamports: number): void {
    const item = [...this.items.values()].find((candidate) => candidate.transfer.depositAddress === to);
    if (!item || item.result || item.received !== null || Date.now() > item.transfer.depositExpiresAtMs) return;
    const { minDepositLamports, maxDepositLamports } = item.transfer;
    if (lamports < minDepositLamports || lamports > maxDepositLamports) return;
    item.received = lamports;
    item.payer = from;
    this.advance(item.transfer.transferId, { phase: "processing", refundable: true, receivedLamports: lamports });
    if (!this.auto) return;
    const id = item.transfer.transferId;
    setTimeout(() => this.advance(id, { refundable: false, payoutDeadlineMs: Date.now() + AUTO_PAYOUT_WINDOW_MS }), AUTO_LOCK_AFTER_MS).unref();
    setTimeout(() => this.advance(id, { paidLamports: Math.floor(lamports / 2) }), AUTO_HALF_PAID_AFTER_MS).unref();
    setTimeout(() => this.finish(id, "paid"), AUTO_PAID_AFTER_MS).unref();
  }

  /** Fake mode for people: an imaginary outside wallet pays the user's own wallet, a few seconds from now. */
  autoPayWallet(walletAddress: string): void {
    if (!this.auto) return;
    setTimeout(() => this.payFromOutside(walletAddress, AUTO_DEPOSIT_LAMPORTS), AUTO_PAY_AFTER_MS).unref();
  }

  /** Fake mode for people: an imaginary outside wallet pays each private deposit a few seconds after it is shown. */
  private autoPayDeposit(transferId: string): void {
    setTimeout(() => {
      const item = this.items.get(transferId);
      // Only deposits: a private withdraw is paid by the user's wallet through the fake chain.
      if (item && !item.last && !this.sends.some((send) => send.to === item.transfer.depositAddress) && item.transfer.metadata.kind === "deposit") {
        this.payFromOutside(item.transfer.depositAddress, AUTO_DEPOSIT_LAMPORTS);
      }
    }, AUTO_PAY_AFTER_MS).unref();
  }

  // ---------------------------------------------------------------------------------------------
  // The fake Solana RPC endpoint
  // ---------------------------------------------------------------------------------------------

  /**
   * Starts the JSON-RPC server on a free port (or `port`) and returns its URL. `routes` adds JSON
   * routes next to it: the fake Privy of fakePrivy.ts, the /control of fake-main.ts.
   */
  async listen(port = 0, routes: Routes = {}): Promise<string> {
    this.server = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        const route = routes[request.url ?? ""];
        if (route) {
          const answer = (status: number, body: unknown) => {
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(body));
          };
          return void Promise.resolve()
            .then(() => route(JSON.parse(text || "{}") as Record<string, never>))
            .then((body) => answer(HTTP.ok, body), (error: unknown) => answer(HTTP.badRequest, { error: error instanceof Error ? error.message : "error" }));
        }
        if (this.rpcMode === "refuse") {
          response.writeHead(HTTP.forbidden, { "content-type": "application/json" });
          return response.end('{"jsonrpc":"2.0","error":{"code":403,"message":"Access forbidden"},"id":1}');
        }
        const { id, method, params } = JSON.parse(text) as { id: number; method: string; params: unknown[] };
        let body: object;
        try {
          body = { jsonrpc: "2.0", id, result: this.rpc(method, params) };
        } catch (error) {
          body = { jsonrpc: "2.0", id, error: { code: PREFLIGHT_FAILURE, message: error instanceof Error ? error.message : "error" } };
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(port, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stopListening(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((resolve) => (this.server ? this.server.close(resolve) : resolve(null)));
  }

  private rpc(method: string, params: unknown[]): unknown {
    const context = { slot: this.height };
    switch (method) {
      case "getBalance": {
        const address = params[0] as string;
        // Fake mode for people: a wallet seen for the first time holds 5 SOL.
        if (this.auto && !this.balances.has(address) && ![...this.items.values()].some((item) => item.transfer.depositAddress === address)) {
          this.setBalance(address, 5_000_000_000);
        }
        return { context, value: this.balance(address) };
      }
      case "getLatestBlockhash":
        // A new blockhash each time, as on a live cluster: a new payment never reuses a signature.
        return { context, value: { blockhash: getBase58Decoder().decode(randomBytes(32)), lastValidBlockHeight: this.height + BLOCKHASH_LIFETIME_BLOCKS } };
      case "getBlockHeight":
        return this.height;
      case "getSignatureStatuses": {
        const status = this.signatures.get((params[0] as string[])[0]!);
        return { context, value: [status ? { err: status.err, confirmationStatus: status.confirmationStatus ?? "confirmed" } : null] };
      }
      case "sendTransaction":
        return this.sendTransaction(params[0] as string);
      default:
        throw new Error(`fake RPC: ${method} is not scripted`);
    }
  }

  /** Decodes, checks the signature, then moves the lamports: one System transfer, or it is refused. */
  private sendTransaction(wire: string): string {
    const { messageBytes, signatures } = getTransactionDecoder().decode(Buffer.from(wire, "base64"));
    const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
    const [payer, signatureBytes] = Object.entries(signatures)[0] as [string, Uint8Array];
    const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(getAddressEncoder().encode(payer as never))]), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(messageBytes), publicKey, signatureBytes)) throw new Error("signature verification failed");
    const signature = getBase58Decoder().decode(signatureBytes);
    if (this.signatures.has(signature)) throw new Error("AlreadyProcessed");
    if (this.rpcMode === "drop") return signature;
    if (this.rpcMode === "fail") {
      this.signatures.set(signature, { err: { InstructionError: [0, "Custom"] }, confirmationStatus: this.failedConfirmation });
      return signature;
    }

    const instruction = message.instructions[0]!;
    const data = Buffer.from(instruction.data ?? []);
    const accounts = message.staticAccounts as readonly string[];
    if (accounts[instruction.programAddressIndex] !== SYSTEM_PROGRAM || data.readUInt32LE(0) !== SYSTEM_TRANSFER_INDEX) throw new Error("not a System transfer");
    const from = accounts[instruction.accountIndices![0]!]!;
    const to = accounts[instruction.accountIndices![1]!]!;
    const lamports = Number(data.readBigUInt64LE(4));
    if (this.balance(from) < lamports + FEE_LAMPORTS) throw new Error("insufficient funds");
    this.credit(from, -(lamports + FEE_LAMPORTS));
    this.credit(to, lamports);
    this.signatures.set(signature, { err: null });
    this.sends.push({ signature, from, to, lamports, instructions: message.instructions.length });
    this.onTransfer(from, to, lamports);
    this.save();
    return signature;
  }
}
