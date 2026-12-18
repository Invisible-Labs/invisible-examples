// What the API answers, shared by the server and the page. No secret appears in any of these.
import type { PayoutWindow, TransferPhase } from "@invisible-labs/sdk/transfer";

export type PaymentState = "to_sign" | "signed" | "confirmed" | "failed" | "not_sent";
/** Real Mainnet, or the scripted fake of test/. */
export type Environment = "mainnet" | "fake";

/** One deposit or withdrawal, as the page shows it. */
export type OperationView = {
  id: string;
  kind: "deposit" | "withdraw";
  private: boolean;
  /**
   * Withdrawals: the amount the user chose. Private deposits: the amount received, null until a
   * deposit is credited (the request itself carries no amount).
   */
  amountLamports: number | null;
  /** Withdrawals: the outside address. Deposits go to the user's own wallet. */
  destination: string | null;
  payoutWindow: PayoutWindow | null;
  createdAtMs: number;
  /**
   * Private deposit still to pay: where, the accepted range (inclusive), and how long a payment
   * sent now is still in time.
   */
  depositRequest: { address: string; minLamports: number; maxLamports: number; remainingMs: number } | null;
  /** Private only. */
  phase: TransferPhase | null;
  refundable: boolean;
  /** Private only: gross lamports of the credited deposit. Null until a deposit is credited. */
  receivedLamports: number | null;
  paidLamports: number;
  payoutDeadlineMs: number | null;
  outcome: "paid" | "refunded" | "expired" | "failed" | null;
  refundedLamports: number | null;
  /** Private, paid: the signatures of the payout transactions (two or three for some instant payouts). */
  payoutSignatures: string[];
  /** Private, refunded: the signature of the refund transaction, when the coordinator reports it. */
  refundSignature: string | null;
  /** The status could not be read for now: nothing is claimed. */
  notFollowed: boolean;
  /** Private deposit: SOL was seen on the deposit address. */
  paymentSeen: boolean;
  /** Withdrawals: the payment made by the user's wallet. `signature` is null until the wallet signed. */
  payment: { state: PaymentState; signature: string | null } | null;
  /**
   * The payment waits for the wallet's signature: the unsigned transaction (base64) to hand to
   * the wallet. The server accepts back only this exact message, signed.
   */
  signRequest: { transaction: string } | null;
  /** Private withdraw with no payment that left or may still leave: a new one can be prepared. */
  canPay: boolean;
};

export type Limits = {
  privateMinLamports: number;
  privateMaxLamports: number;
  networkFeeLamports: number;
  rentExemptMinLamports: number;
};

/** What the page needs before anyone signs in. Nothing here is secret. */
export type PublicConfig = {
  environment: Environment;
  /** The Privy App ID (public). Null in fake mode: the page then uses the fake sign-in of test/. */
  privyAppId: string | null;
  /** The Solana RPC endpoint Privy's confirmation screen uses in the browser. */
  walletRpcUrl: string;
};

export type AppState = {
  environment: Environment;
  /** The user's embedded Solana wallet, as Privy reports it to the server. */
  account: { walletAddress: string };
  /** Read from the chain. Null: the Solana RPC did not answer, nothing is claimed. */
  balanceLamports: number | null;
  limits: Limits;
  /** Newest first. */
  operations: OperationView[];
};

/** `recoveryCode`: given once, with the first answer to a creation. `notice`: a sentence to show. */
export type Created = { operation: OperationView; recoveryCode: string | null; notice: string | null };
export type ApiError = { error: { code: string; message: string } };
