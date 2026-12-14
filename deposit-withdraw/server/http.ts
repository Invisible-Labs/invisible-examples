// The HTTP API the page calls. node:http only.
//
//   POST   /api/session                 demo sign-in { name }
//   DELETE /api/session                 sign out
//   GET    /api/state                   account, wallet address, balance, operations
//   POST   /api/deposits                private deposit { amountSol, requestId } -> Recovery Code once
//   POST   /api/withdrawals             { amountSol, destination, private, payoutWindow?, requestId }
//   POST   /api/operations/:id/pay      pay a private withdraw whose payment never left
//   POST   /api/operations/:id/refund   refund while the transfer is refundable
//   POST   /api/refunds                 refund with { recoveryCode } alone
//
// The session is an HttpOnly cookie. Every change must come from the page's own origin.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AppState, Environment } from "../shared/api.ts";
import { SESSION_MS, type Accounts } from "./accounts.ts";
import { AppError, errorLabel, refuse } from "./errors.ts";
import { solToLamports } from "./money.ts";
import { PAYOUT_WINDOWS, type Operations } from "./operations.ts";
import type { Account } from "./store.ts";

const SESSION_COOKIE = "deposit_withdraw_session";
const MAX_BODY_BYTES = 4 * 1024;
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION_ROUTE = /^\/api\/operations\/([A-Za-z0-9_-]{1,128})\/(pay|refund)$/;
const READ_METHODS = new Set(["GET", "HEAD"]);
const HTTP = { ok: 200, created: 201 } as const;

type Reply = { status: number; body: unknown; cookie?: string };
type Body = Record<string, unknown>;

function sessionToken(request: IncomingMessage): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return value;
  }
  return undefined;
}

const cookie = (value: string, maxAgeMs: number) =>
  `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1_000)}`;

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

export function createHttpServer(accounts: Accounts, operations: Operations, webOrigins: readonly string[], environment: Environment): Server {
  const state = async (account: Account): Promise<AppState> => ({ environment, ...(await operations.state(account)) });

  async function route(request: IncomingMessage): Promise<Reply> {
    const method = request.method ?? "GET";
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    // A change is accepted only from the page itself: another site cannot use the visitor's session.
    if (!READ_METHODS.has(method) && !webOrigins.includes(request.headers.origin ?? "")) throw refuse.forbidden();

    const token = sessionToken(request);
    if (path === "/api/session" && method === "POST") {
      const signedIn = await accounts.signIn((await readJson(request)).name);
      return { status: HTTP.ok, body: await state(signedIn.account), cookie: cookie(signedIn.token, SESSION_MS) };
    }
    if (path === "/api/session" && method === "DELETE") {
      accounts.signOut(token);
      return { status: HTTP.ok, body: {}, cookie: cookie("", 0) };
    }

    const account: Account | undefined = accounts.bySession(token);
    if (!account) throw refuse.signedOut();

    if (path === "/api/state" && method === "GET") return { status: HTTP.ok, body: await state(account) };
    if (path === "/api/deposits" && method === "POST") {
      const body = await readJson(request);
      return { status: HTTP.created, body: await operations.createPrivateDeposit(account, { amountLamports: amount(body), requestId: requestId(body) }) };
    }
    if (path === "/api/withdrawals" && method === "POST") {
      const body = await readJson(request);
      const payoutWindow = PAYOUT_WINDOWS.find((window) => window === (body.payoutWindow ?? "instant"));
      if (typeof body.destination !== "string" || typeof body.private !== "boolean" || !payoutWindow) throw refuse.badRequest();
      const created = await operations.createWithdrawal(account, {
        amountLamports: amount(body), destination: body.destination.trim(), isPrivate: body.private, payoutWindow, requestId: requestId(body),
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
    if (one?.[2] === "refund") return { status: HTTP.ok, body: { message: await operations.refund(account, one[1]!) } };
    throw refuse.notFound();
  }

  function send(response: ServerResponse, { status, body, cookie: setCookie }: Reply): void {
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(setCookie !== undefined && { "set-cookie": setCookie }),
    });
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
