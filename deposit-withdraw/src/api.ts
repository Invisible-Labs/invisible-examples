// Calls to this app's own server. The session is an HttpOnly cookie: the page never sees a token,
// a wallet key or any secret. Errors come back as plain sentences written by the server.
import type { ApiError, AppState, Created, OperationView } from "../shared/api.ts";

const UNREACHABLE_TEXT = "We could not reach the server. Check your connection, then try again.";
const GENERIC_TEXT = "Something went wrong. Please try again.";
const SIGNED_OUT_STATUS = 401;

/** `answered`: the server refused, nothing was started. Otherwise the outcome is unknown. */
export class ApiFailure extends Error {
  readonly answered: boolean;
  readonly signedOut: boolean;
  constructor(sentence: string, answered: boolean, signedOut = false) {
    super(sentence);
    this.answered = answered;
    this.signedOut = signedOut;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure(UNREACHABLE_TEXT, false);
  }
  const json = (await response.json().catch(() => null)) as (T & Partial<ApiError>) | null;
  if (response.ok && json !== null) return json;
  // Only a sentence the server wrote is shown. A proxy error page, or anything else, is not.
  const sentence = typeof json?.error?.message === "string" ? json.error.message : null;
  throw new ApiFailure(sentence ?? (response.ok ? GENERIC_TEXT : UNREACHABLE_TEXT), sentence !== null, response.status === SIGNED_OUT_STATUS);
}

export type WithdrawRequest = { amountSol: string; destination: string; private: boolean; payoutWindow: string; requestId: string };

export const api = {
  signIn: (name: string) => call<AppState>("POST", "/api/session", { name }),
  signOut: () => call<object>("DELETE", "/api/session"),
  state: () => call<AppState>("GET", "/api/state"),
  privateDeposit: (amountSol: string, requestId: string) => call<Created>("POST", "/api/deposits", { amountSol, requestId }),
  withdraw: (request: WithdrawRequest) => call<Created>("POST", "/api/withdrawals", request),
  pay: (id: string) => call<{ operation: OperationView }>("POST", `/api/operations/${encodeURIComponent(id)}/pay`),
  refund: (id: string) => call<{ message: string }>("POST", `/api/operations/${encodeURIComponent(id)}/refund`),
  refundByCode: (recoveryCode: string) => call<{ message: string }>("POST", "/api/refunds", { recoveryCode }),
};

export const failureText = (error: unknown) => (error instanceof ApiFailure ? error.message : GENERIC_TEXT);
