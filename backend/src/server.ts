// HTTP backend that opens private SOL transfers with the Invisible SDK for your own app.
//
//   POST /transfers               open a transfer (no amount), returns the deposit request and the Recovery Code once
//   GET  /transfers               the caller's transfers
//   GET  /transfers/:id           status and last event of one transfer
//   POST /transfers/:id/refund    refund before the payout is locked (optional { recoveryCode })
//   POST /refunds                 refund with { recoveryCode } alone, when no record is left
//
// Every route needs `Authorization: Bearer <API_KEY>`. A transfer belongs to the key that created
// it (API_KEYS can list several named keys). Records (with their Recovery Code) live in an encrypted folder, so a
// restart resumes every open transfer. Built on node:http only. The service runs on Solana Mainnet:
// these are real SOL.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { CommandError, normalizeError, PolicyValidationError } from "@invisible-labs/sdk";
import { fileStorage } from "@invisible-labs/sdk/node";
import {
  connect,
  close,
  createTransfer,
  listTransfers,
  refundTransfer,
  waitForTransfer,
  type PayoutWindow,
  type TransferRecord,
  type TransferResult,
} from "@invisible-labs/sdk/transfer";

const LAMPORTS_PER_SOL = 1_000_000_000n;
const SOL_DECIMALS = 9;
const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
const NETWORK = "mainnet";
/** Names this app in the hash of your user ids. Never change it. */
const APP_NAMESPACE = "backend.invisible-examples";
const SECRET_BYTES = 32;
const MIN_USER_ID_SECRET_BYTES = 32;
const MIN_API_KEY_LENGTH = 32;
const DEFAULT_CALLER = "default";
const DEFAULT_PORT = 3000;
const DEFAULT_HOST = "127.0.0.1";
const MAX_BODY_BYTES = 16 * 1024;
/** Delay before watching a transfer again after waitForTransfer rejected (attestation, network). */
const REWATCH_DELAY_MS = 30_000;
const WEBHOOK_ATTEMPTS = 3;
const WEBHOOK_RETRY_MS = 5_000;
const WEBHOOK_TIMEOUT_MS = 10_000;
const WEBHOOK_SIGNATURE_HEADER = "x-webhook-signature";
const OWNER_KEY = "owner";
const TRANSFER_ROUTE = /^\/transfers\/([^/]+)$/;
const REFUND_ROUTE = /^\/transfers\/([^/]+)\/refund$/;
const REFUND_BY_CODE_PATH = "/refunds";
const HTTP = {
  ok: 200,
  created: 201,
  badRequest: 400,
  unauthorized: 401,
  notFound: 404,
  conflict: 409,
  tooLarge: 413,
  unavailable: 503,
} as const;

// Every setting comes from the environment (a .env file is optional, see package.json "start").
const env = process.env;
function fail(message: string): never {
  console.error(`Configuration error: ${message}`);
  process.exit(1);
}
const dataDir = env.DATA_DIR || "./data";
const demoMode = env.DEMO_MODE === "true";
const port = Number(env.PORT || DEFAULT_PORT);
const host = env.HOST || DEFAULT_HOST;
const webhookUrl = env.WEBHOOK_URL || "";
const webhookSecret = env.WEBHOOK_SECRET || "";

/**
 * STORAGE_KEY encrypts the transfer records (with their Recovery Codes) on disk; USER_ID_SECRET keys
 * the hash of your user ids; API_KEY lets your app call this service. All come from a secret store,
 * outside DATA_DIR. STORAGE_KEY and USER_ID_SECRET are two separate secrets and never change. Only
 * DEMO_MODE=true generates them into DATA_DIR, so a quick test needs no setting.
 */
function loadSecrets(): { storageKey: string; userIdSecret: string; apiKeys: string } {
  const apiKeys = env.API_KEYS || (env.API_KEY ? `${DEFAULT_CALLER}=${env.API_KEY}` : "");
  if (env.STORAGE_KEY && env.USER_ID_SECRET && apiKeys) {
    return { storageKey: env.STORAGE_KEY, userIdSecret: env.USER_ID_SECRET, apiKeys };
  }
  if (!demoMode) fail("set STORAGE_KEY, USER_ID_SECRET and API_KEY (or DEMO_MODE=true for a quick local test)");
  console.warn("DEMO_MODE: secrets generated in DATA_DIR. Do not use this for real users.");
  const file = join(dataDir, "demo-secrets.json");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const fresh = {
      storageKey: randomBytes(SECRET_BYTES).toString("base64"),
      userIdSecret: randomBytes(SECRET_BYTES).toString("base64"),
      apiKey: randomBytes(SECRET_BYTES).toString("hex"),
    };
    writeFileSync(file, JSON.stringify(fresh), { mode: 0o600, flag: "wx" });
    console.warn(`DEMO_MODE: API key written to ${file}`);
  }
  const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  // A demo folder made before USER_ID_SECRET existed. Never delete it: it may hold open transfers.
  if (!saved.userIdSecret) fail(`${file} has no "userIdSecret": add one to that file (openssl rand -base64 32), see README "Upgrading"`);
  return { storageKey: saved.storageKey!, userIdSecret: saved.userIdSecret, apiKeys: `${DEFAULT_CALLER}=${saved.apiKey!}` };
}
const secrets = loadSecrets();
const storageKey = Buffer.from(secrets.storageKey, "base64");
if (storageKey.length !== SECRET_BYTES) fail(`STORAGE_KEY must be ${SECRET_BYTES} bytes in base64 (openssl rand -base64 32)`);
// Checked here: the SDK would only refuse a short secret at the first transfer. Never logged.
const { userIdSecret } = secrets;
if (Buffer.byteLength(userIdSecret, "utf8") < MIN_USER_ID_SECRET_BYTES || userIdSecret.trim() !== userIdSecret) {
  fail(`USER_ID_SECRET must be at least ${MIN_USER_ID_SECRET_BYTES} bytes, without leading or trailing whitespace (openssl rand -base64 32)`);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest();
/** "name=key,name2=key2" (API_KEYS) or a single API_KEY. Only the hashes stay in memory. */
const callers = secrets.apiKeys.split(",").filter(Boolean).map((entry) => {
  const separator = entry.indexOf("=");
  const name = entry.slice(0, separator);
  const key = entry.slice(separator + 1);
  if (!/^[\w-]+$/.test(name) || key.length < MIN_API_KEY_LENGTH) {
    fail(`API_KEY must have at least ${MIN_API_KEY_LENGTH} characters (API_KEYS: name=key,...)`);
  }
  return { name, keyHash: sha256(key) };
});
if (callers.length === 0) fail("API_KEYS is empty");

const client = await connect({
  network: NETWORK,
  // Persistence is off by default. Turn it on so encrypted records survive restarts:
  // a crash after the deposit loses nothing.
  clientPersistence: true,
  storage: fileStorage(join(dataDir, "transfers"), { encryptionKey: storageKey }),
  // Hashes each of your user ids locally (keyed with USER_ID_SECRET), so a user's own deposits
  // never pay that user. Never rotate the secret: earlier deposits would no longer be excluded.
  appNamespace: APP_NAMESPACE,
  userIdSecret,
  ...(env.INVISIBLE_COORDINATOR_URL && { coordinatorUrl: env.INVISIBLE_COORDINATOR_URL }),
});
if (!client.durableStorage) fail("transfer records would live in memory only; check DATA_DIR");

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function formatSol(lamports: number): string {
  const whole = BigInt(lamports) / LAMPORTS_PER_SOL;
  const fraction = (BigInt(lamports) % LAMPORTS_PER_SOL).toString().padStart(SOL_DECIMALS, "0");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

/** Returns the caller name for a valid Bearer key. Constant time per key. */
function authenticate(request: IncomingMessage): string {
  const header = request.headers.authorization ?? "";
  const presented = sha256(header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "");
  const caller = callers.find(({ keyHash }) => timingSafeEqual(keyHash, presented));
  if (!caller) throw new HttpError(HTTP.unauthorized, "missing or invalid API key");
  return caller.name;
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(HTTP.tooLarge, "body too large");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  throw new HttpError(HTTP.badRequest, "body must be a JSON object");
}

/** The caller's own record, or 404: another caller's transfer looks like an unknown one. */
async function ownRecord(owner: string, transferId: string): Promise<TransferRecord | undefined> {
  const records = await listTransfers(client);
  const record = records.find(({ transfer }) => transfer.transferId === transferId);
  if (record && record.transfer.metadata[OWNER_KEY] !== owner) throw new HttpError(HTTP.notFound, "unknown transfer");
  return record;
}

/** The accepted deposit range of a request (inclusive), in SOL and lamports. */
function depositRange({ minDepositLamports, maxDepositLamports }: TransferRecord["transfer"]) {
  return {
    minDepositSol: formatSol(minDepositLamports),
    maxDepositSol: formatSol(maxDepositLamports),
    minDepositLamports,
    maxDepositLamports,
  };
}

/** SOL amounts of a paid outcome: the credited deposit, what the destination received, the fee. */
function paidAmounts(result: TransferResult) {
  if (result.outcome !== "paid") return {};
  return {
    receivedSol: formatSol(result.receivedLamports),
    paidSol: formatSol(result.paidLamports),
    feeSol: formatSol(result.feeLamports),
  };
}

/** The credited deposit in lamports, or null while no deposit is credited. */
function receivedLamports({ last, result }: TransferRecord): number | null {
  const lamports = result?.outcome === "paid" ? result.receivedLamports : (last?.receivedLamports ?? 0);
  return lamports > 0 ? lamports : null;
}

function view(record: TransferRecord) {
  const { transfer, last, result } = record;
  const received = receivedLamports(record);
  const paid = result?.outcome === "paid" ? result : null;
  return {
    transferId: transfer.transferId,
    state: result?.outcome ?? last?.phase ?? "awaiting_deposit",
    ...depositRange(transfer),
    // The amount the user actually sent and that was credited: credit this one, never a guess.
    receivedSol: received === null ? null : formatSol(received),
    receivedLamports: received,
    paidSol: paid ? formatSol(paid.paidLamports) : null,
    feeSol: paid ? formatSol(paid.feeLamports) : null,
    destination: transfer.destination,
    payoutWindow: transfer.payoutWindow,
    depositAddress: transfer.depositAddress,
    depositExpiresAt: new Date(transfer.depositExpiresAtMs).toISOString(),
    refundable: !result && Boolean(last?.refundable),
    last,
    result,
  };
}

/** Maps SDK errors: invalid input 400, coordinator refusal 409, anything else 503. */
function sdkError(error: unknown): HttpError {
  const message = normalizeError(error);
  const invalidInput = error instanceof PolicyValidationError || error instanceof TypeError || error instanceof RangeError;
  if (invalidInput) return new HttpError(HTTP.badRequest, message);
  if (error instanceof CommandError && error.coordinatorCode !== undefined) return new HttpError(HTTP.conflict, message);
  return new HttpError(HTTP.unavailable, message);
}

async function handleCreate(owner: string, body: Record<string, unknown>) {
  // A request carries no amount: the user's first deposit inside the range sets it. An `amountSol`
  // from an older client is ignored.
  const payoutWindow = PAYOUT_WINDOWS.find((window) => window === (body.payoutWindow ?? "instant"));
  const { destination, userId } = body;
  if (typeof destination !== "string" || !payoutWindow) {
    throw new HttpError(HTTP.badRequest, `expected { destination, userId, payoutWindow?: ${PAYOUT_WINDOWS.join("|")} }`);
  }
  // Required: without it the same-user protection would be silently off for this transfer.
  if (typeof userId !== "string" || userId === "" || userId.trim() !== userId) {
    throw new HttpError(HTTP.badRequest, "userId is required: the stable id of the paying user in your app, exactly as stored (non-empty, no surrounding whitespace)");
  }
  const transfer = await createTransfer(client, {
    destination,
    payoutWindow,
    userId: `${owner}:${userId}`, // one id space per API key
    metadata: { [OWNER_KEY]: owner }, // stays in local storage, never sent
  }).catch((error: unknown) => {
    throw sdkError(error);
  });
  void watch(transfer.transferId, owner);
  return {
    transferId: transfer.transferId,
    depositAddress: transfer.depositAddress,
    ...depositRange(transfer),
    depositExpiresAt: new Date(transfer.depositExpiresAtMs).toISOString(),
    payoutWindow: transfer.payoutWindow,
    // Returned once, never again and never logged: give it to your user.
    recoveryCode: transfer.recoveryCode,
  };
}

async function handleRefund(owner: string, transferId: string, body: Record<string, unknown>) {
  const { recoveryCode } = body;
  if (recoveryCode !== undefined && typeof recoveryCode !== "string") {
    throw new HttpError(HTTP.badRequest, "recoveryCode must be a string");
  }
  const record = await ownRecord(owner, transferId);
  // Without a stored record (lost DATA_DIR), the Recovery Code alone authorizes the refund.
  if (!record && recoveryCode === undefined) throw new HttpError(HTTP.notFound, "unknown transfer");
  const accepted = await refundTransfer(client, transferId, recoveryCode === undefined ? {} : { recoveryCode }).catch(
    (error: unknown) => {
      throw sdkError(error);
    },
  );
  return { transferId: accepted.transferId, refundSol: formatSol(accepted.amountLamports), tracked: accepted.tracked };
}

/** Refund with the Recovery Code alone: your app lost the transfer id, or this service its records. */
async function handleRefundByCode(body: Record<string, unknown>) {
  const { recoveryCode } = body;
  if (typeof recoveryCode !== "string" || recoveryCode.trim() === "") {
    throw new HttpError(HTTP.badRequest, "expected { recoveryCode }");
  }
  const accepted = await refundTransfer(client, { recoveryCode: recoveryCode.trim() }).catch((error: unknown) => {
    throw sdkError(error);
  });
  return { transferId: accepted.transferId, refundSol: formatSol(accepted.amountLamports), tracked: accepted.tracked };
}

async function route(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
  const owner = authenticate(request);
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  const method = request.method ?? "GET";
  if (method === "POST" && path === "/transfers") {
    return { status: HTTP.created, body: await handleCreate(owner, await readJson(request)) };
  }
  if (method === "GET" && path === "/transfers") {
    const records = await listTransfers(client);
    return { status: HTTP.ok, body: records.filter(({ transfer }) => transfer.metadata[OWNER_KEY] === owner).map(view) };
  }
  const one = TRANSFER_ROUTE.exec(path);
  if (method === "GET" && one) {
    const record = await ownRecord(owner, decodeURIComponent(one[1]!));
    if (!record) throw new HttpError(HTTP.notFound, "unknown transfer");
    return { status: HTTP.ok, body: view(record) };
  }
  const refund = REFUND_ROUTE.exec(path);
  if (method === "POST" && refund) {
    return { status: HTTP.ok, body: await handleRefund(owner, decodeURIComponent(refund[1]!), await readJson(request)) };
  }
  if (method === "POST" && path === REFUND_BY_CODE_PATH) {
    return { status: HTTP.ok, body: await handleRefundByCode(await readJson(request)) };
  }
  throw new HttpError(HTTP.notFound, "no such route");
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

const server = createServer((request, response) => {
  route(request).then(
    ({ status, body }) => send(response, status, body),
    (error: unknown) => {
      if (error instanceof HttpError) return send(response, error.status, { error: error.message });
      console.error(`${request.method} ${request.url}:`, normalizeError(error));
      send(response, HTTP.unavailable, { error: "internal error, try again" });
    },
  );
});

/** Optional: POST the outcome to WEBHOOK_URL, signed with HMAC-SHA256 of the body. Best effort. */
async function notify(owner: string, result: TransferResult): Promise<void> {
  if (!webhookUrl) return;
  const body = JSON.stringify({ owner, ...result, ...paidAmounts(result) });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (webhookSecret) {
    headers[WEBHOOK_SIGNATURE_HEADER] = `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`;
  }
  for (let attempt = 1; attempt <= WEBHOOK_ATTEMPTS; attempt++) {
    try {
      const reply = await fetch(webhookUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS) });
      if (reply.ok) return;
      console.error(`webhook ${result.transferId}: HTTP ${reply.status}`);
    } catch (error) {
      console.error(`webhook ${result.transferId}:`, normalizeError(error));
    }
    await new Promise((resolve) => setTimeout(resolve, WEBHOOK_RETRY_MS));
  }
}

/** Follows one transfer to its outcome (kept in the record), then calls the webhook. Never throws. */
async function watch(transferId: string, owner: string): Promise<void> {
  for (;;) {
    try {
      const result = await waitForTransfer(client, transferId);
      console.log(`transfer ${transferId}: ${result.outcome}`);
      await notify(owner, result);
      return;
    } catch (error) {
      // The transfer goes on without us; watch it again a bit later.
      console.error(`watch ${transferId}:`, normalizeError(error));
      await new Promise((resolve) => setTimeout(resolve, REWATCH_DELAY_MS));
    }
  }
}

// Resume every transfer that was open when the server stopped.
for (const { transfer } of await listTransfers(client, { active: true })) {
  const owner = transfer.metadata[OWNER_KEY];
  if (owner) void watch(transfer.transferId, owner);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void close(client).then(() => process.exit(0))));
}
server.listen(port, host, () => console.log(`listening on http://${host}:${port} (Solana ${NETWORK})`));
