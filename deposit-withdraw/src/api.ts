// Calls to this app's own server. Each one carries the user's Privy access token, which the
// server verifies; the page never sees a wallet key or any secret. Errors come back as plain
// sentences written by the server.
import type { ApiError, AppState, Created, OperationView, PublicConfig } from "../shared/api.ts";

const UNREACHABLE_TEXT = "We could not reach the server. Check your connection, then try again.";
const GENERIC_TEXT = "Something went wrong. Please try again.";
const SIGNED_OUT_TEXT = "Please sign in again.";
const SIGNED_OUT_STATUS = 401;
const WALLET_NOT_READY_CODE = "wallet_not_ready";

/** `answered`: the server refused, nothing was started. Otherwise the outcome is unknown. */
export class ApiFailure extends Error {
  readonly answered: boolean;
  readonly signedOut: boolean;
  /** The server knows the user, but Privy has not created the wallet yet. */
  readonly walletNotReady: boolean;
  constructor(sentence: string, answered: boolean, signedOut = false, walletNotReady = false) {
    super(sentence);
    this.answered = answered;
    this.signedOut = signedOut;
    this.walletNotReady = walletNotReady;
  }
}

/** Where the access token comes from: the sign-in provider (src/session/). Asked before each call. */
let accessToken: () => Promise<string | null> = async () => null;
export function setAccessTokenSource(source: () => Promise<string | null>): void {
  accessToken = source;
}

async function call<T>(method: string, path: string, body?: unknown, signedIn = true): Promise<T> {
  // No token: signed out. A token that could not be fetched (offline): unknown, not a sign-out.
  const token = signedIn ? await accessToken().catch(() => { throw new ApiFailure(UNREACHABLE_TEXT, false); }) : null;
  if (signedIn && token === null) throw new ApiFailure(SIGNED_OUT_TEXT, true, true);
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: { ...(token !== null && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure(UNREACHABLE_TEXT, false);
  }
  const json = (await response.json().catch(() => null)) as (T & Partial<ApiError>) | null;
  if (response.ok && json !== null) return json;
  // Only a sentence the server wrote is shown. A proxy error page, or anything else, is not.
  const sentence = typeof json?.error?.message === "string" ? json.error.message : null;
  throw new ApiFailure(
    sentence ?? (response.ok ? GENERIC_TEXT : UNREACHABLE_TEXT), sentence !== null,
    response.status === SIGNED_OUT_STATUS, json?.error?.code === WALLET_NOT_READY_CODE,
  );
}

export type WithdrawRequest = { amountSol: string; destination: string; private: boolean; requestId: string };

export const api = {
  config: () => call<PublicConfig>("GET", "/api/config", undefined, false),
  state: () => call<AppState>("GET", "/api/state"),
  /** No amount: the user sends any amount in the range, and what arrives is credited. */
  privateDeposit: (requestId: string) => call<Created>("POST", "/api/deposits", { requestId }),
  withdraw: (request: WithdrawRequest) => call<Created>("POST", "/api/withdrawals", request),
  pay: (id: string) => call<{ operation: OperationView }>("POST", `/api/operations/${encodeURIComponent(id)}/pay`),
  submitSignature: (id: string, signedTransaction: string) =>
    call<{ operation: OperationView }>("POST", `/api/operations/${encodeURIComponent(id)}/signature`, { signedTransaction }),
  refund: (id: string) => call<{ message: string }>("POST", `/api/operations/${encodeURIComponent(id)}/refund`),
  refundByCode: (recoveryCode: string) => call<{ message: string }>("POST", "/api/refunds", { recoveryCode }),
};

export const failureText = (error: unknown) => (error instanceof ApiFailure ? error.message : GENERIC_TEXT);
