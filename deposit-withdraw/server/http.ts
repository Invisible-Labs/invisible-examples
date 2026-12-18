// The HTTP API the page calls. node:http only.
//
//   GET    /api/config                     what the page needs before sign-in (Privy App ID, public)
//   GET    /api/state                      wallet address, balance, operations
//   POST   /api/deposits                   private deposit { requestId }, no amount -> Recovery Code once
//   POST   /api/withdrawals                { amountSol, destination, private, requestId } -> a transaction to sign
//   POST   /api/operations/:id/pay         build the payment of a private withdraw again, when none can still land
//   POST   /api/operations/:id/signature   { signedTransaction }: what the user's wallet signed; checked, stored, sent
//   POST   /api/operations/:id/refund      refund while the transfer is refundable
//   POST   /api/refunds                    refund with { recoveryCode } alone
//
// Every call but /api/config carries the user's Privy access token (`Authorization: Bearer`),
// verified on each request. Every change must also come from the page's own origin.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AppState, PublicConfig } from "../shared/api.ts";
import type { Accounts } from "./accounts.ts";
import { AppError, errorLabel, refuse } from "./errors.ts";
import { solToLamports } from "./money.ts";
import { WITHDRAW_PAYOUT_WINDOW, type Operations } from "./operations.ts";
import type { Account } from "./store.ts";

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/;
const MAX_BODY_BYTES = 4 * 1024;
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION_ROUTE = /^\/api\/operations\/([A-Za-z0-9_-]{1,128})\/(pay|signature|refund)$/;
/** A signed transfer is about 300 base64 characters. */
const SIGNED_TRANSACTION_PATTERN = /^[A-Za-z0-9+/]{1,2048}={0,2}$/;
const READ_METHODS = new Set(["GET", "HEAD"]);
const HTTP = { ok: 200, created: 201 } as const;

type Reply = { status: number; body: unknown };
type Body = Record<string, unknown>;

const accessToken = (request: IncomingMessage): string | undefined => BEARER.exec(request.headers.authorization ?? "")?.[1];

async function readJson(request: IncomingMessage): Promise<Body> {
  if (!(request.headers["content-type"] ?? "").startsWith("application/json")) throw refuse.badRequest();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw refuse.tooLarge();
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Body;
  } catch {}
  throw refuse.badRequest();
}

function requestId(body: Body): string {
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) throw refuse.badRequest();
  return body.requestId;
}

/** Text that is not an amount becomes 0: below every minimum, so it is refused with the range sentence. */
function amount(body: Body): number {
  return solToLamports(body.amountSol) ?? 0;
}

export function createHttpServer(accounts: Accounts, operations: Operations, webOrigins: readonly string[], publicConfig: PublicConfig): Server {
  const state = async (account: Account): Promise<AppState> => ({ environment: publicConfig.environment, ...(await operations.state(account)) });

  async function route(request: IncomingMessage): Promise<Reply> {
    const method = request.method ?? "GET";
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    // A change is accepted only from the page itself: another site cannot use the visitor's session.
    if (!READ_METHODS.has(method) && !webOrigins.includes(request.headers.origin ?? "")) throw refuse.forbidden();

    if (path === "/api/config" && method === "GET") return { status: HTTP.ok, body: publicConfig };

    // Who is calling is decided here, from the verified token alone. Refused: nothing below runs.
    const account: Account = await accounts.byAccessToken(accessToken(request));

    if (path === "/api/state" && method === "GET") return { status: HTTP.ok, body: await state(account) };
    if (path === "/api/deposits" && method === "POST") {
      // No amount: the user sends any amount in the range, and what arrives is credited.
      const body = await readJson(request);
      return { status: HTTP.created, body: await operations.createPrivateDeposit(account, { requestId: requestId(body) }) };
    }
    if (path === "/api/withdrawals" && method === "POST") {
      const body = await readJson(request);
      if (typeof body.destination !== "string" || typeof body.private !== "boolean") throw refuse.badRequest();
      const created = await operations.createWithdrawal(account, {
        amountLamports: amount(body), destination: body.destination.trim(), isPrivate: body.private, payoutWindow: WITHDRAW_PAYOUT_WINDOW, requestId: requestId(body),
      });
      return { status: HTTP.created, body: created };
    }
    if (path === "/api/refunds" && method === "POST") {
      const { recoveryCode } = await readJson(request);
      if (typeof recoveryCode !== "string" || recoveryCode.trim() === "") throw refuse.badRecoveryCode();
      return { status: HTTP.ok, body: { message: await operations.refundByCode(recoveryCode.trim()) } };
    }
    const one = method === "POST" ? OPERATION_ROUTE.exec(path) : null;
    if (one?.[2] === "pay") return { status: HTTP.ok, body: { operation: await operations.retryPayment(account, one[1]!) } };
    if (one?.[2] === "signature") {
      const { signedTransaction } = await readJson(request);
      if (typeof signedTransaction !== "string" || !SIGNED_TRANSACTION_PATTERN.test(signedTransaction)) throw refuse.badSignature();
      return { status: HTTP.ok, body: { operation: await operations.submitSignature(account, one[1]!, signedTransaction) } };
    }
    if (one?.[2] === "refund") return { status: HTTP.ok, body: { message: await operations.refund(account, one[1]!) } };
    throw refuse.notFound();
  }

  function send(response: ServerResponse, { status, body }: Reply): void {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(body));
  }

  return createServer((request, response) => {
    route(request).then(
      (reply) => send(response, reply),
      (error: unknown) => {
        // The path can hold a transfer id, never a secret: Recovery Codes travel in bodies only.
        if (!(error instanceof AppError)) console.error(`${request.method} ${request.url}: ${errorLabel(error)}`);
        const refusal = error instanceof AppError ? error : refuse.generic();
        send(response, { status: refusal.status, body: { error: { code: refusal.code, message: refusal.message } } });
      },
    );
  });
}
