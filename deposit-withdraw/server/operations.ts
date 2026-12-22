// Deposits and withdrawals of one account, with or without the Private toggle.
//
//   Private deposit    the server opens an Invisible transfer to the user's embedded wallet; the
//                      user pays its one-time deposit address from an outside wallet, any amount in
//                      the accepted range. The request carries no amount: what arrives is credited.
//   Private withdraw   the server opens a transfer to the outside address, then the user's embedded
//                      wallet pays the deposit address the amount the user chose: one payment, once.
//   Toggle off         deposit: the user sends to their wallet address. Withdraw: one direct transfer.
//
// The user's wallet signs in the browser (the server holds no key), so a payment has two steps:
// the server builds the transaction and stores it (`to_sign`); the page hands it to the wallet and
// posts the signed result back; the server checks it, stores it (`signed`), then sends it.
//
// Three rules keep a payment from being made twice:
//   1. the server accepts a signature only for the exact transaction it built and stored;
//   2. a signed transaction is written to disk before it leaves this process, and only this
//      process sends it;
//   3. no new transaction is built while an earlier one may still land. Until then the wallet is
//      handed the same bytes again: signing them twice gives the same signature, which lands once.
import { randomUUID } from "node:crypto";
import { PolicyValidationError, StorageError } from "@invisible-labs/sdk";
import {
  depositWindowRemainingMs,
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  type PayoutWindow,
  type Transfer,
  type TransferPhase,
} from "@invisible-labs/sdk/transfer";
import { isAddress } from "@solana/kit";
import { amountRefusal, AppError, createRefusal, errorLabel, refundRefusal, REFUND_SENTENCE, refuse } from "./errors.ts";
import type { AppState, Created, Limits, OperationView } from "../shared/api.ts";
import { lamportsToSol } from "./money.ts";
import type { PrivateTransfers } from "./privateTransfers.ts";
import { RpcError, type SolanaRpc } from "./solanaRpc.ts";
import type { Account, Operation, Payment, PrivateLeg, Store } from "./store.ts";
import { acceptSignature, BadSignedTransaction, buildTransfer } from "./walletPayment.ts";

/** A private withdrawal is always paid instantly once matched: the app offers no payout window. */
export const WITHDRAW_PAYOUT_WINDOW: PayoutWindow = "instant";
/** One signature, no priority fee. */
const NETWORK_FEE_LAMPORTS = 5_000;
/** A Solana account holds nothing or at least this much (rent-exempt minimum of an empty account). */
const RENT_EXEMPT_MIN_LAMPORTS = 890_880;
/** Blocks to wait after a blockhash expired before saying "never sent": covers an RPC node that is behind. */
const EXPIRY_MARGIN_BLOCKS = 150;
const FIRST_PHASE: TransferPhase = "awaiting_deposit";
const METADATA = { owner: "ownerId", kind: "kind", request: "requestId", amount: "amountLamports" } as const;

export type Timings = {
  /** Between two looks at a payment that has not landed yet. */
  settlePollMs: number;
  /** Before following a transfer again after `wait` rejected (attestation, network). */
  rewatchMs: number;
  /** Between two looks at a deposit address still waiting for the user's payment. */
  depositSeenPollMs: number;
  /** How long a wallet balance is reused before the chain is read again. */
  balanceTtlMs: number;
};
const DEFAULT_TIMINGS: Timings = { settlePollMs: 2_000, rewatchMs: 30_000, depositSeenPollMs: 5_000, balanceTtlMs: 5_000 };

export type Deps = { store: Store; transfers: PrivateTransfers; rpc: SolanaRpc; timings?: Partial<Timings> };

export type WithdrawInput = { amountLamports: number; destination: string; isPrivate: boolean; payoutWindow: PayoutWindow; requestId: string };

export class Operations {
  private readonly store: Store;
  private readonly transfers: PrivateTransfers;
  private readonly rpc: SolanaRpc;
  private readonly timings: Timings;
  /** One wallet action at a time per account: the tail of each account's queue. */
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly refunding = new Set<string>();
  private readonly notFollowed = new Set<string>();
  private readonly balances = new Map<string, { lamports: number; readAtMs: number }>();
  private stopped = false;

  constructor({ store, transfers, rpc, timings }: Deps) {
    this.store = store;
    this.transfers = transfers;
    this.rpc = rpc;
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
  }

  readonly limits: Limits = {
    privateMinLamports: MIN_ENTRY_AMOUNT_LAMPORTS,
    privateMaxLamports: MAX_ENTRY_AMOUNT_LAMPORTS,
    networkFeeLamports: NETWORK_FEE_LAMPORTS,
    rentExemptMinLamports: RENT_EXEMPT_MIN_LAMPORTS,
  };

  // ---------------------------------------------------------------------------------------------
  // Deposit
  // ---------------------------------------------------------------------------------------------

  /**
   * Private deposit: the payout goes to the user's embedded wallet, the user pays from outside.
   * No amount is asked: the user sends any amount in the range, and the amount received is credited.
   */
  createPrivateDeposit(account: Account, input: { requestId: string }): Promise<Created> {
    return this.oneAtATime(account.id, async () => {
      const repeated = this.repeatedRequest(account, input.requestId);
      if (repeated) return repeated;
      // Each open transfer holds a slot shared by every app: one unpaid deposit per account.
      if (this.ownOperations(account).some((operation) => this.depositRequest(operation) !== null)) throw refuse.depositOpen();
      const transfer = await this.openTransfer(account, input.requestId, "deposit", {
        destination: account.walletAddress, // the user's Privy wallet: the address the normal deposit screen shows
        payoutWindow: "instant",
      });
      const operation = this.record(account, input.requestId, "deposit", transfer, null);
      void this.watchDepositAddress(operation);
      return { operation: this.view(operation), recoveryCode: transfer.recoveryCode, notice: null };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Withdraw
  // ---------------------------------------------------------------------------------------------

  createWithdrawal(account: Account, input: WithdrawInput): Promise<Created> {
    return this.oneAtATime(account.id, async () => {
      const repeated = this.repeatedRequest(account, input.requestId);
      if (repeated) return repeated;
      const { amountLamports, destination } = input;
      if (!isAddress(destination)) throw refuse.badAddress();
      if (destination === account.walletAddress) throw refuse.ownWallet();
      if (input.isPrivate) this.checkPrivateAmount(amountLamports);
      else if (amountLamports < RENT_EXEMPT_MIN_LAMPORTS) throw amountRefusal.publicMinimum(lamportsToSol(RENT_EXEMPT_MIN_LAMPORTS));
      await this.checkWalletCovers(account, amountLamports);

      if (!input.isPrivate) {
        // Toggle off: one direct, public transfer, built and stored in one step.
        const payment = await this.buildPayment(account, destination, amountLamports);
        const operation: Operation = {
          id: randomUUID(), ownerId: account.id, requestId: input.requestId, kind: "withdraw",
          amountLamports, destination, createdAtMs: Date.now(), transfer: null, payment,
        };
        this.store.data.operations.push(operation);
        this.store.save();
        void this.settle(operation);
        return { operation: this.view(operation), recoveryCode: null, notice: null };
      }

      // The amount is the payment this server builds from the user's wallet below, never a field of
      // the request: the transfer accepts any amount in its range and credits what arrives.
      const transfer = await this.openTransfer(account, input.requestId, "withdraw", { destination, payoutWindow: input.payoutWindow }, amountLamports);
      const operation = this.record(account, input.requestId, "withdraw", transfer, amountLamports);
      // The transfer exists whatever happens next. If the payment cannot be built now, nothing
      // was sent: the page says so and offers to pay while the window is open.
      const notice = await this.preparePayment(account, operation).then(() => null, (error: unknown) => this.sentence(error));
      // The payer is the user's own wallet, so a refund comes back to it: the code is the user's.
      return { operation: this.view(operation), recoveryCode: transfer.recoveryCode, notice };
    });
  }

  /**
   * "Pay now" on a private withdraw whose payment never left (RPC down at creation, signature
   * refused in the wallet, expired blockhash). A payment still waiting for its signature is
   * answered as it is: the same transaction, never a second one.
   */
  retryPayment(account: Account, operationId: string): Promise<OperationView> {
    return this.oneAtATime(account.id, async () => {
      const operation = this.store.operation(account.id, operationId);
      if (!operation) throw refuse.notFound();
      if (this.signable(operation)) return this.view(operation);
      if (!this.payable(operation)) throw refuse.notPayable();
      await this.checkWalletCovers(account, operation.amountLamports!); // payable: a known amount
      await this.preparePayment(account, operation);
      return this.view(operation);
    });
  }

  /**
   * Builds the payment of a private withdraw: one direct transfer of the amount the user chose, from
   * the user's wallet to the deposit address. Nothing is sent here. Called with the account's queue held.
   */
  private async preparePayment(account: Account, operation: Operation): Promise<void> {
    const leg = operation.transfer;
    if (!leg || !this.payable(operation)) return;
    await this.checkStillToPay(leg);
    operation.payment = await this.buildPayment(account, leg.depositAddress, operation.amountLamports!); // payable: a known amount
    this.store.save(); // on disk before the page sees it
    void this.settle(operation);
  }

  /** Checked before a payment is built, and again before it leaves. */
  private async checkStillToPay(leg: NonNullable<Operation["transfer"]>): Promise<void> {
    // A late payment is not credited. The SDK keeps a 5 min margin.
    if (depositWindowRemainingMs(leg.depositExpiresAtMs) === 0) throw refuse.windowClosed();
    // An address that already holds SOL was paid. An unreadable chain refuses too: a missed
    // window costs nothing, a second payment is lost.
    if ((await this.read(() => this.rpc.getBalance(leg.depositAddress))) > 0) throw refuse.alreadyPaid();
  }

  private async buildPayment(account: Account, to: string, amountLamports: number): Promise<Payment> {
    const { blockhash, lastValidBlockHeight } = await this.read(() => this.rpc.getLatestBlockhash());
    const unsignedTransaction = buildTransfer({ from: account.walletAddress, to, amountLamports, blockhash, lastValidBlockHeight });
    return { state: "to_sign", unsignedTransaction, signature: null, wireTransaction: null, lastValidBlockHeight };
  }

  /**
   * The page posts what the user's wallet signed. Accepted only if it is the stored transaction,
   * byte for byte, signed by the account's wallet. Then it is written to disk, then sent.
   */
  submitSignature(account: Account, operationId: string, signedTransaction: string): Promise<OperationView> {
    return this.oneAtATime(account.id, async () => {
      const operation = this.store.operation(account.id, operationId);
      const payment = operation?.payment;
      if (!operation || !payment) throw refuse.notFound();
      // The same answer posted twice (lost reply, double click): already taken, nothing new.
      if (payment.state === "signed" || payment.state === "confirmed") return this.view(operation);
      if (!this.signable(operation)) throw refuse.notSignable();
      let accepted: Awaited<ReturnType<typeof acceptSignature>>;
      try {
        accepted = await acceptSignature(payment.unsignedTransaction, signedTransaction, account.walletAddress);
      } catch (error) {
        if (error instanceof BadSignedTransaction) throw refuse.badSignature();
        throw error;
      }
      // The user took their time in the wallet: look again right before the payment leaves.
      if (operation.transfer) await this.checkStillToPay(operation.transfer);
      // `settle` may have declared it expired while the lines above waited.
      if (payment.state !== "to_sign") throw refuse.notSignable();
      payment.signature = accepted.signature;
      payment.wireTransaction = accepted.wireTransaction;
      payment.state = "signed";
      this.store.save(); // on disk before the transaction leaves
      await this.rpc.sendTransaction(accepted.wireTransaction).catch(() => undefined); // `settle` sends it again until the chain answers
      return this.view(operation);
    });
  }

  /**
   * Follows a payment until it is over. Waiting for its signature: only its expiry ends it.
   * Signed: only the chain concludes. A send that errors, or an RPC that does not answer, leaves
   * it "signed". Sending the same bytes again is safe: one signature lands at most once.
   */
  private async settle(operation: Operation): Promise<void> {
    const payment = operation.payment;
    if (!payment) return;
    const open = () => payment.state === "to_sign" || payment.state === "signed";
    while (!this.stopped && open()) {
      try {
        const state = payment.signature === null ? "unknown" : await this.rpc.getSignatureState(payment.signature);
        if (state !== "unknown") {
          this.concludePayment(operation, payment, state === "succeeded" ? "confirmed" : "failed");
        } else if ((await this.rpc.getFinalizedBlockHeight()) > payment.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
          // Its blockhash expired for good. Never signed: nothing exists to land. Signed: read
          // once more, then it is certain that it never landed.
          if (payment.signature === null || (await this.rpc.getSignatureState(payment.signature)) === "unknown") {
            this.concludePayment(operation, payment, "not_sent");
          }
        } else if (payment.wireTransaction !== null) {
          await this.rpc.sendTransaction(payment.wireTransaction).catch(() => undefined);
        }
      } catch {
        // The chain could not be read: unknown stays unknown.
      }
      if (open()) await this.sleep(this.timings.settlePollMs);
    }
  }

  private concludePayment(operation: Operation, payment: Payment, state: "confirmed" | "failed" | "not_sent"): void {
    payment.state = state;
    this.store.save();
    this.forgetBalance(operation.ownerId);
    console.log(`payment of ${operation.id}: ${state}`);
  }

  // ---------------------------------------------------------------------------------------------
  // Refund
  // ---------------------------------------------------------------------------------------------

  /** The refund button: only the owner, only while the last update says it is refundable. */
  async refund(account: Account, operationId: string): Promise<string> {
    const operation = this.store.operation(account.id, operationId);
    if (!operation?.transfer) throw refuse.notFound();
    if (operation.transfer.result || !operation.transfer.last?.refundable) throw refuse.refundRefused();
    if (this.refunding.has(operation.id)) return REFUND_SENTENCE.requested; // double click
    this.refunding.add(operation.id);
    try {
      await this.transfers.refund(operation.id);
      return REFUND_SENTENCE.requested;
    } catch (error) {
      const refusal = refundRefusal(error, false);
      if (refusal instanceof AppError) throw refusal;
      return refusal.maybeAccepted;
    } finally {
      this.refunding.delete(operation.id);
    }
  }

  /** The Recovery Code form: the code alone is the permission, no stored record is needed. */
  async refundByCode(recoveryCode: string): Promise<string> {
    try {
      const accepted = await this.transfers.refundByCode(recoveryCode);
      return accepted.tracked ? REFUND_SENTENCE.requested : REFUND_SENTENCE.requestedUntracked;
    } catch (error) {
      const refusal = refundRefusal(error, true);
      if (refusal instanceof AppError) throw refusal;
      return refusal.maybeAccepted;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // What the page shows
  // ---------------------------------------------------------------------------------------------

  async state(account: Account): Promise<Omit<AppState, "environment">> {
    return {
      account: { walletAddress: account.walletAddress },
      /** Read from the chain. Null: the RPC did not answer, nothing is claimed. */
      balanceLamports: await this.balance(account),
      limits: this.limits,
      operations: this.ownOperations(account).map((operation) => this.view(operation)).reverse(),
    };
  }

  private view(operation: Operation): OperationView {
    const leg = operation.transfer;
    const result = leg?.result ?? null;
    const received = receivedLamports(leg);
    return {
      id: operation.id,
      kind: operation.kind,
      private: leg !== null,
      // A private deposit has no amount of its own: it is the amount received, once credited.
      amountLamports: operation.amountLamports ?? received,
      destination: operation.kind === "withdraw" ? operation.destination : null,
      payoutWindow: leg?.payoutWindow ?? null,
      createdAtMs: operation.createdAtMs,
      depositRequest: this.depositRequest(operation),
      phase: leg ? (leg.last?.phase ?? FIRST_PHASE) : null,
      refundable: leg !== null && result === null && Boolean(leg.last?.refundable),
      receivedLamports: received,
      paidLamports: result?.outcome === "paid" ? result.paidLamports : (leg?.last?.paidLamports ?? 0),
      payoutDeadlineMs: leg?.last?.payoutDeadlineMs ?? null,
      outcome: result?.outcome ?? null,
      refundedLamports: result?.outcome === "refunded" ? result.refundedLamports : null,
      payoutSignatures: result?.outcome === "paid" ? result.payouts.map((payout) => payout.signature) : [],
      refundSignature: result?.outcome === "refunded" ? result.signature : null,
      notFollowed: result === null && this.notFollowed.has(operation.id),
      paymentSeen: leg?.paymentSeen ?? false,
      payment: operation.payment && { state: operation.payment.state, signature: operation.payment.signature },
      signRequest: this.signable(operation) ? { transaction: operation.payment!.unsignedTransaction } : null,
      canPay: this.canPay(operation),
    };
  }

  /** The deposit address of a private deposit, only while paying it is still right. */
  private depositRequest(operation: Operation): OperationView["depositRequest"] {
    const leg = operation.transfer;
    if (operation.kind !== "deposit" || !leg || leg.result || leg.paymentSeen) return null;
    if ((leg.last?.phase ?? FIRST_PHASE) !== FIRST_PHASE) return null;
    const remainingMs = depositWindowRemainingMs(leg.depositExpiresAtMs);
    return remainingMs > 0 ? { address: leg.depositAddress, minLamports: leg.minDepositLamports, maxLamports: leg.maxDepositLamports, remainingMs } : null;
  }

  /** A private withdraw whose transfer still waits for its payment. */
  private awaitsPayment(operation: Operation): boolean {
    const leg = operation.transfer;
    return operation.kind === "withdraw" && leg !== null && !leg.result && (leg.last?.phase ?? FIRST_PHASE) === FIRST_PHASE;
  }

  /**
   * A private withdraw still waiting for its payment, with no payment that landed or may still land.
   * Its amount must be known: a transfer adopted after a crash without it is never paid by guess.
   */
  private payable(operation: Operation): boolean {
    const state = operation.payment?.state;
    return this.awaitsPayment(operation) && operation.amountLamports !== null && state !== "to_sign" && state !== "signed" && state !== "confirmed";
  }

  /** A payment built by the server that the wallet can still sign. */
  private signable(operation: Operation): boolean {
    if (operation.payment?.state !== "to_sign") return false;
    if (!operation.transfer) return true; // a direct withdrawal: only its blockhash ends it
    return this.awaitsPayment(operation) && depositWindowRemainingMs(operation.transfer.depositExpiresAtMs) > 0;
  }

  private canPay(operation: Operation): boolean {
    return this.payable(operation) && depositWindowRemainingMs(operation.transfer!.depositExpiresAtMs) > 0;
  }

  private async balance(account: Account): Promise<number | null> {
    const cached = this.balances.get(account.id);
    if (cached && Date.now() - cached.readAtMs < this.timings.balanceTtlMs) return cached.lamports;
    try {
      const lamports = await this.rpc.getBalance(account.walletAddress);
      this.balances.set(account.id, { lamports, readAtMs: Date.now() });
      return lamports;
    } catch {
      return null;
    }
  }

  private forgetBalance(accountId: string): void {
    this.balances.delete(accountId);
  }

  // ---------------------------------------------------------------------------------------------
  // Following transfers, start and stop
  // ---------------------------------------------------------------------------------------------

  /** After a restart: adopt transfers created right before a crash, then follow everything open. */
  async resume(): Promise<void> {
    for (const { transfer, last } of await this.transfers.listActive()) {
      const owner = this.store.account(transfer.metadata[METADATA.owner] ?? "");
      const kind = transfer.metadata[METADATA.kind];
      const known = this.store.data.operations.some((operation) => operation.id === transfer.transferId);
      if (known || !owner || (kind !== "deposit" && kind !== "withdraw")) continue;
      // Created, but the server stopped before recording it. Nothing was paid: no payment is ever
      // signed before the operation is on disk. A withdrawal gets back the amount the user chose.
      const amountLamports = kind === "withdraw" ? storedAmount(transfer.metadata[METADATA.amount]) : null;
      const operation = this.record(owner, transfer.metadata[METADATA.request] ?? randomUUID(), kind, transfer, amountLamports, false);
      operation.transfer!.last = last;
      this.store.save();
    }
    for (const operation of this.store.data.operations) {
      if (operation.transfer && !operation.transfer.result) {
        void this.follow(operation);
        if (operation.kind === "deposit") void this.watchDepositAddress(operation);
      }
      if (operation.payment?.state === "to_sign" || operation.payment?.state === "signed") void this.settle(operation);
    }
  }

  stop(): void {
    this.stopped = true;
  }

  /** Follows one transfer to its outcome. Never throws: `wait` can reject while the transfer goes on. */
  private async follow(operation: Operation): Promise<void> {
    const leg = operation.transfer!;
    while (!this.stopped && !leg.result) {
      try {
        const result = await this.transfers.wait(operation.id, (update) => {
          if (leg.result) return; // an outcome wins over an older update that arrives late
          leg.last = update;
          this.notFollowed.delete(operation.id);
          this.store.save();
        });
        leg.result = result;
        this.notFollowed.delete(operation.id);
        this.store.save();
        this.forgetBalance(operation.ownerId);
        console.log(`transfer ${operation.id}: ${result.outcome}`);
      } catch (error) {
        if (this.stopped) return;
        this.notFollowed.add(operation.id);
        console.error(`transfer ${operation.id}: not followed (${errorLabel(error)})`);
        if (error instanceof StorageError || error instanceof PolicyValidationError) return; // will not heal by itself
        await this.sleep(this.timings.rewatchMs);
      }
    }
  }

  /**
   * Private deposit: the user pays by hand, so this server cannot mark the payment itself. Once
   * SOL shows on the deposit address the request is hidden: a second payment is not credited.
   */
  private async watchDepositAddress(operation: Operation): Promise<void> {
    const leg = operation.transfer!;
    while (!this.stopped && this.depositRequest(operation) !== null) {
      await this.sleep(this.timings.depositSeenPollMs);
      try {
        if (!leg.paymentSeen && (await this.rpc.getBalance(leg.depositAddress)) > 0) {
          leg.paymentSeen = true;
          this.store.save();
        }
      } catch {
        // Not readable now: look again later.
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Shared steps
  // ---------------------------------------------------------------------------------------------

  private ownOperations(account: Account): Operation[] {
    return this.store.data.operations.filter((operation) => operation.ownerId === account.id);
  }

  /** A request already served (double click, retry after a lost answer): the same operation, no new one. */
  private repeatedRequest(account: Account, requestId: string): Created | null {
    const operation = this.ownOperations(account).find((candidate) => candidate.requestId === requestId);
    // The Recovery Code is given once, with the first answer.
    return operation ? { operation: this.view(operation), recoveryCode: null, notice: null } : null;
  }

  private checkPrivateAmount(amountLamports: number): void {
    if (amountLamports < MIN_ENTRY_AMOUNT_LAMPORTS || amountLamports > MAX_ENTRY_AMOUNT_LAMPORTS) {
      throw amountRefusal.privateRange(lamportsToSol(MIN_ENTRY_AMOUNT_LAMPORTS), lamportsToSol(MAX_ENTRY_AMOUNT_LAMPORTS));
    }
  }

  /**
   * The wallet pays the amount and the network fee, and is left empty or above the rent minimum.
   * Payments built or signed but not landed yet are counted as spent: the balance does not show them.
   */
  private async checkWalletCovers(account: Account, amountLamports: number): Promise<void> {
    const inFlight = this.ownOperations(account)
      .filter((operation) => operation.payment?.state === "to_sign" || operation.payment?.state === "signed")
      .reduce((sum, operation) => sum + (operation.amountLamports ?? 0) + NETWORK_FEE_LAMPORTS, 0);
    const left = (await this.read(() => this.rpc.getBalance(account.walletAddress))) - inFlight - amountLamports - NETWORK_FEE_LAMPORTS;
    if (left < 0) throw refuse.insufficient();
    if (left > 0 && left < RENT_EXEMPT_MIN_LAMPORTS) throw amountRefusal.keepRent(lamportsToSol(RENT_EXEMPT_MIN_LAMPORTS));
  }

  private async openTransfer(
    account: Account,
    requestId: string,
    kind: Operation["kind"],
    // No amount: the request carries none. The SDK credits the one deposit it receives in range.
    input: { destination: string; payoutWindow: PayoutWindow },
    /** Withdrawals: the payment the user's wallet makes, kept locally to adopt the transfer after a crash. */
    walletPaymentLamports: number | null = null,
  ): Promise<Transfer> {
    try {
      return await this.transfers.create({
        ...input,
        // The account id, the same on every deposit and withdrawal of this person. Never the
        // wallet address, never one id per wallet.
        userId: account.id,
        // Stays in the SDK's local record, never sent. Used to adopt the transfer after a crash.
        metadata: {
          [METADATA.owner]: account.id, [METADATA.kind]: kind, [METADATA.request]: requestId,
          ...(walletPaymentLamports !== null && { [METADATA.amount]: String(walletPaymentLamports) }),
        },
      });
    } catch (error) {
      console.error(`create ${kind}: refused (${errorLabel(error)})`);
      throw createRefusal(error);
    }
  }

  private record(
    account: Account, requestId: string, kind: Operation["kind"], transfer: Transfer | Omit<Transfer, "recoveryCode" | "statusSecret">,
    amountLamports: number | null, follow = true,
  ): Operation {
    const operation: Operation = {
      id: transfer.transferId, ownerId: account.id, requestId, kind,
      amountLamports, destination: transfer.destination, createdAtMs: transfer.createdAtMs,
      transfer: {
        depositAddress: transfer.depositAddress, depositExpiresAtMs: transfer.depositExpiresAtMs,
        minDepositLamports: transfer.minDepositLamports, maxDepositLamports: transfer.maxDepositLamports,
        payoutWindow: transfer.payoutWindow, last: null, result: null, paymentSeen: false,
      },
      payment: null,
    };
    this.store.data.operations.push(operation);
    this.store.save();
    if (follow) void this.follow(operation);
    return operation;
  }

  /** A chain read that must succeed before money moves. Its failure means: nothing was sent. */
  private async read<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      console.error(`Solana read failed (${errorLabel(error)})`);
      if (error instanceof RpcError) throw refuse.solanaDown();
      throw error;
    }
  }

  private sentence(error: unknown): string {
    return (error instanceof AppError ? error : refuse.generic()).message;
  }

  private oneAtATime<T>(accountId: string, run: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(accountId) ?? Promise.resolve()).then(run, run);
    const tail = result.catch(() => undefined).finally(() => {
      if (this.queues.get(accountId) === tail) this.queues.delete(accountId);
    });
    this.queues.set(accountId, tail);
    return result;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms).unref());
  }
}

/** Gross lamports of the credited deposit, from the outcome or the last update. Null until credited. */
function receivedLamports(leg: PrivateLeg | null): number | null {
  if (!leg) return null;
  if (leg.result?.outcome === "paid") return leg.result.receivedLamports;
  const received = leg.last?.receivedLamports ?? 0;
  return received > 0 ? received : null;
}

/** The wallet payment kept in the transfer's local metadata. Null when missing or not a lamport count. */
function storedAmount(text: string | undefined): number | null {
  const lamports = Number(text);
  return text !== undefined && Number.isSafeInteger(lamports) && lamports > 0 ? lamports : null;
}
