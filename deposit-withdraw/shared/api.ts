// What the API answers, shared by the server and the page. No secret appears in any of these.
import type { PayoutWindow, TransferPhase } from "@invisible-labs/sdk/transfer";

export type PaymentState = "signed" | "confirmed" | "failed" | "not_sent";
/** Real Mainnet, or the scripted fake of test/. */
export type Environment = "mainnet" | "fake";

/** One deposit or withdrawal, as the page shows it. */
export type OperationView = {
  id: string;
  kind: "deposit" | "withdraw";
  private: boolean;
  amountLamports: number;
  /** Withdrawals: the outside address. Deposits go to the user's own wallet. */
  destination: string | null;
  payoutWindow: PayoutWindow | null;
  createdAtMs: number;
  /** Private deposit still to pay: where, and how long a payment sent now is still in time. */
  depositRequest: { address: string; remainingMs: number } | null;
  /** Private only. */
  phase: TransferPhase | null;
  refundable: boolean;
  paidLamports: number;
  payoutDeadlineMs: number | null;
  outcome: "paid" | "refunded" | "expired" | "failed" | null;
  refundedLamports: number | null;
  /** The status could not be read for now: nothing is claimed. */
  notFollowed: boolean;
  /** Private deposit: SOL was seen on the deposit address. */
  paymentSeen: boolean;
  /** Withdrawals: the payment made by the user's wallet in the app. */
  payment: { state: PaymentState; signature: string } | null;
  /** Private withdraw whose payment did not leave: it can be sent now. */
  canPay: boolean;
};

export type Limits = {
  privateMinLamports: number;
  privateMaxLamports: number;
  networkFeeLamports: number;
  rentExemptMinLamports: number;
};

export type AppState = {
  environment: Environment;
  account: { name: string; walletAddress: string };
  /** Read from the chain. Null: the Solana RPC did not answer, nothing is claimed. */
  balanceLamports: number | null;
  limits: Limits;
  /** Newest first. */
  operations: OperationView[];
};

/** `recoveryCode`: given once, with the first answer to a creation. `notice`: a sentence to show. */
export type Created = { operation: OperationView; recoveryCode: string | null; notice: string | null };
export type ApiError = { error: { code: string; message: string } };
