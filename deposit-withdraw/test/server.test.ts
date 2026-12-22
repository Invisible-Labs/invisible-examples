// The real server against the scripted world of fakes.ts and the fake Privy of fakePrivy.ts: no
// network, no SOL, no Privy app. Run: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startApp } from "../server/app.ts";
import { ConfigError, loadConfig, loadPrivySettings } from "../server/config.ts";
import { solanaRpc } from "../server/solanaRpc.ts";
import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { buildTransfer } from "../server/walletPayment.ts";
import { FakePrivy } from "./fakePrivy.ts";
import { FAKE_COST_LAMPORTS, FAKE_ERRORS, FakeWorld, type FakeErrorName } from "./fakes.ts";

const ORIGIN = "http://localhost:5180";
const SOL = 1_000_000_000;
const FEE = 5_000;
const OUTSIDE = "SysvarRent111111111111111111111111111111111";
const MIN_DEPOSIT = 1.5 * SOL;
const MAX_DEPOSIT = 100 * SOL;
const FAST = { settlePollMs: 10, rewatchMs: 10, depositSeenPollMs: 10, balanceTtlMs: 0 };
// Nothing a user reads may look like this: codes, lamport counts, serialized objects.
const RAW = /object Object|REJECTED|ERR_|INVALID_|RETRYABLE|NOISE_|awaiting_deposit|undefined|\d{7,}/;
const uuid = () => crypto.randomUUID();
const PUBLIC_KEY_PEM = (generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "pem", type: "spki" }) as string).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Json = Record<string, any>;
type Reply = { status: number; body: Json };
type User = {
  accessToken: string;
  call: (method: string, path: string, body?: Json) => Promise<Reply>;
  state: () => Promise<Json>;
  /** The user's wallet signs the transaction of this operation, and the page posts it back. */
  sign: (operation: Json) => Promise<Reply>;
  /** Creates a withdrawal, then signs its payment as the page does. Answers the creation. */
  withdraw: (body: Json) => Promise<Reply>;
};

let dir: string;
let world: FakeWorld;
const privy = new FakePrivy();
let rpcUrl: string;
let app: { port: number; stop: () => Promise<void> };
const logged: string[] = [];

async function boot(): Promise<void> {
  const config = loadConfig({ DEMO_MODE: "true", DATA_DIR: dir, PORT: "0", WEB_ORIGIN: ORIGIN });
  app = await startApp({
    config, transfers: world.transfers, rpc: solanaRpc(rpcUrl), privy: privy.gateway, publicConfig: { environment: "fake", privyAppId: null }, timings: FAST,
  });
}

const request = async (method: string, path: string, headers: Record<string, string>, body?: Json): Promise<Reply> => {
  const response = await fetch(`http://127.0.0.1:${app.port}${path}`, {
    method,
    headers: { ...headers, ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Json };
};

/** A browser signed in with (fake) Privy: sends its access token and the page's origin. */
async function signIn(name: string): Promise<User> {
  const { accessToken } = privy.signIn(name);
  const call: User["call"] = (method, path, body) => request(method, path, { origin: ORIGIN, authorization: `Bearer ${accessToken}` }, body);
  const sign: User["sign"] = async (operation) =>
    call("POST", `/api/operations/${operation.id}/signature`, { signedTransaction: await privy.sign(accessToken, operation.signRequest.transaction) });
  const withdraw: User["withdraw"] = async (body) => {
    const created = await call("POST", "/api/withdrawals", body);
    if (created.body.operation?.signRequest) assert.equal((await sign(created.body.operation)).status, 200);
    return created;
  };
  assert.equal((await call("GET", "/api/state")).status, 200);
  return { accessToken, call, state: async () => (await call("GET", "/api/state")).body, sign, withdraw };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await sleep(10);
  }
  throw new Error("condition not reached");
}
const operation = (user: User, id: string, done: (operation: Json) => boolean) =>
  until(async () => (await user.state()).operations.find((candidate: Json) => candidate.id === id) as Json, done);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "deposit-withdraw-test-"));
  world = new FakeWorld();
  rpcUrl = await world.listen();
  for (const level of ["log", "warn", "error"] as const) {
    console[level] = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
  }
  await boot();
});
after(async () => {
  await app.stop();
  await world.stopListening();
  rmSync(dir, { recursive: true, force: true });
});

describe("startup", () => {
  const base = { STORAGE_KEY: Buffer.alloc(32, 1).toString("base64"), USER_ID_SECRET: "x".repeat(32) };
  test("refuses a short USER_ID_SECRET, missing or reused secrets", () => {
    assert.throws(() => loadConfig({ ...base, USER_ID_SECRET: "tooshort10" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, USER_ID_SECRET: `${"x".repeat(32)}\n` }), ConfigError);
    assert.throws(() => loadConfig({}), ConfigError);
    assert.throws(() => loadConfig({ STORAGE_KEY: base.STORAGE_KEY }), ConfigError);
    assert.throws(() => loadConfig({ ...base, USER_ID_SECRET: base.STORAGE_KEY }), ConfigError);
    assert.equal(loadConfig(base).userIdSecret, base.USER_ID_SECRET);
  });

  test("the real server refuses to start without a Privy app, and says what to set", () => {
    assert.throws(() => loadPrivySettings({}), (error: Error) => error instanceof ConfigError && /PRIVY_APP_ID and PRIVY_APP_SECRET missing/.test(error.message) && /start:fake/.test(error.message));
    assert.throws(() => loadPrivySettings({ PRIVY_APP_ID: "app" }), (error: Error) => error instanceof ConfigError && /^PRIVY_APP_SECRET missing/.test(error.message));
    assert.throws(() => loadPrivySettings({ PRIVY_APP_ID: " ", PRIVY_APP_SECRET: "secret" }), ConfigError);
    assert.throws(() => loadPrivySettings({ PRIVY_APP_ID: "same", PRIVY_APP_SECRET: "same" }), ConfigError);
    assert.throws(() => loadPrivySettings({ PRIVY_APP_ID: "c".repeat(25), PRIVY_APP_SECRET: "secret", PRIVY_VERIFICATION_KEY: "not a key" }), (error: Error) => error instanceof ConfigError && /PRIVY_VERIFICATION_KEY/.test(error.message));
    assert.throws(() => loadConfig({ DEMO_MODE: "true", DATA_DIR: dir, HOST: "0.0.0.0" }), (error: Error) => error instanceof ConfigError && /DEMO_MODE/.test(error.message));
    assert.throws(() => loadPrivySettings({ PRIVY_APP_ID: "too-short", PRIVY_APP_SECRET: "secret" }), (error: Error) => error instanceof ConfigError && /does not look like a Privy App ID/.test(error.message));
    const appId = "c".repeat(25);
    assert.deepEqual(loadPrivySettings({ PRIVY_APP_ID: appId, PRIVY_APP_SECRET: "secret" }), { appId, appSecret: "secret", verificationKey: undefined });
    assert.equal(loadPrivySettings({ PRIVY_APP_ID: appId, PRIVY_APP_SECRET: "secret", PRIVY_VERIFICATION_KEY: PUBLIC_KEY_PEM.replaceAll("\n", "\\n") }).verificationKey, PUBLIC_KEY_PEM);
  });
});

describe("sign-in with Privy", () => {
  test("the page learns the mode before sign-in; nothing else answers without a valid access token", async () => {
    const config = await request("GET", "/api/config", {});
    assert.deepEqual(Object.keys(config.body).sort(), ["environment", "privyAppId", "walletRpcUrl"]);
    assert.deepEqual([config.status, config.body.environment, config.body.privyAppId], [200, "fake", null]);
    assert.equal((await request("GET", "/api/state", {})).status, 401);
    for (const authorization of ["Bearer not-a-privy-token", "Bearer ", "fake-privy.alice", "Basic fake-privy.alice"]) {
      const reply = await request("GET", "/api/state", { authorization });
      assert.deepEqual([reply.status, reply.body.error.code], [401, "signed_out"], authorization);
    }
  });

  test("the account is the Privy user; its wallet is the one Privy reports, never one the browser names", async () => {
    const user = await signIn("olga");
    const state = await user.state();
    assert.equal(state.account.walletAddress, await privy.walletAddress(user.accessToken));
    assert.deepEqual(Object.keys(state.account), ["walletAddress"]);
    const saved = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as Json;
    assert.deepEqual(saved.accounts.filter((account: Json) => account.id === "did:privy:fake-olga").map((account: Json) => account.walletAddress), [state.account.walletAddress]);
  });

  test("a new user waits until Privy created the wallet; Privy unreachable is not a sign-out", async () => {
    privy.withoutWallet.add("newbie");
    const { accessToken } = privy.signIn("newbie");
    const headers = { origin: ORIGIN, authorization: `Bearer ${accessToken}` };
    const waiting = await request("GET", "/api/state", headers);
    assert.deepEqual([waiting.status, waiting.body.error.code], [409, "wallet_not_ready"]);
    assert.equal((await request("POST", "/api/deposits", headers, { requestId: uuid() })).status, 409);
    privy.down = true;
    const down = await request("GET", "/api/state", headers);
    assert.deepEqual([down.status, down.body.error.code], [503, "sign_in_unreachable"]);
    privy.down = false;
    privy.withoutWallet.delete("newbie");
    const [one, two] = await Promise.all([request("GET", "/api/state", headers), request("GET", "/api/state", headers)]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    const saved = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as Json;
    assert.equal(saved.accounts.filter((account: Json) => account.id === "did:privy:fake-newbie").length, 1);
  });
});

describe("private deposit", () => {
  let alice: User;
  let created: Json;
  const requestId = uuid();

  test("a double click opens one transfer, with no amount, to the user's Privy wallet, with the Privy user id as userId", async () => {
    alice = await signIn("alice");
    const wallet = (await alice.state()).account.walletAddress as string;
    world.createDelayMs = 50;
    const [first, second] = await Promise.all([
      alice.call("POST", "/api/deposits", { requestId }),
      alice.call("POST", "/api/deposits", { requestId }),
    ]);
    world.createDelayMs = 0;
    const creates = world.calls.filter((call) => call.name === "create");
    assert.equal(creates.length, 1);
    const input = creates[0]!.input as Json;
    assert.equal(input.destination, wallet);
    assert.equal(wallet, await privy.walletAddress(alice.accessToken));
    assert.ok(!("amountLamports" in input), "the request carries no amount");
    assert.equal(input.userId, "did:privy:fake-alice"); // the Privy user id: not the wallet address
    assert.equal(first.status, 201);
    assert.equal(first.body.operation.id, second.body.operation.id);
    // The Recovery Code is answered once.
    assert.deepEqual([first.body.recoveryCode, second.body.recoveryCode].filter(Boolean).length, 1);
    created = first.body.recoveryCode ? first.body : second.body;
    assert.match(created.recoveryCode, /^[0-9a-f]{64}$/);
    // The page gets the one-time address, never the wallet address, for this deposit.
    assert.notEqual(created.operation.depositRequest.address, wallet);
    assert.ok(created.operation.depositRequest.remainingMs > 0);
    // The page shows the range of the transfer, and no amount until one is credited.
    assert.deepEqual([created.operation.depositRequest.minLamports, created.operation.depositRequest.maxLamports], [MIN_DEPOSIT, MAX_DEPOSIT]);
    assert.deepEqual([created.operation.amountLamports, created.operation.receivedLamports], [null, null]);
  });

  test("a second private deposit waits for the first one", async () => {
    const again = await alice.call("POST", "/api/deposits", { requestId: uuid() });
    assert.equal(again.status, 409);
    assert.equal(world.calls.filter((call) => call.name === "create").length, 1);
  });

  test("an amount sent by an older page is ignored: never checked, never passed to the transfer", async () => {
    const bob = await signIn("amounts");
    const reply = await bob.call("POST", "/api/deposits", { amountSol: "abc", requestId: uuid() });
    assert.equal(reply.status, 201);
    assert.ok(!("amountLamports" in (world.calls.findLast((call) => call.name === "create")!.input as Json)));
    world.finish(reply.body.operation.id, "expired");
    await operation(bob, reply.body.operation.id, (candidate) => candidate.outcome === "expired");
  });

  test("the payment hides the request; the amount received is credited, a second payment is not", async () => {
    const id = created.operation.id as string;
    const address = created.operation.depositRequest.address as string;
    const sent = 2.5 * SOL; // any amount in the range: the user chose it in their wallet
    world.payFromOutside(address, sent);
    const processing = await operation(alice, id, (candidate) => candidate.phase === "processing");
    assert.equal(processing.depositRequest, null);
    assert.equal(processing.refundable, true);
    assert.deepEqual([processing.receivedLamports, processing.amountLamports], [sent, sent]);
    world.payFromOutside(address, 3 * SOL); // a second payment: not credited
    assert.equal(world.transfer(id)!.received, sent);
    world.advance(id, { refundable: false, paidLamports: SOL }); // first part of an instant payout
    assert.equal((await operation(alice, id, (candidate) => candidate.paidLamports === SOL)).outcome, null);
    world.finish(id, "paid");
    const paid = await operation(alice, id, (candidate) => candidate.outcome === "paid");
    assert.deepEqual([paid.receivedLamports, paid.amountLamports, paid.paidLamports], [sent, sent, sent - FAKE_COST_LAMPORTS]);
    // The page links each payout transaction in an explorer.
    assert.deepEqual([paid.payoutSignatures, paid.refundSignature], [[`fake-payout-${id}`], null]);
    assert.equal((await alice.state()).balanceLamports, paid.paidLamports);
    world.finish(id, "paid"); // a repeated outcome changes nothing
    assert.equal((await alice.state()).balanceLamports, paid.paidLamports);
  });

  test("a payment outside the range, or a late one, is not credited: no amount, no payout", async () => {
    const olaf = await signIn("olaf");
    const wallet = (await olaf.state()).account.walletAddress as string;
    const uncredited = async (lamports: number, late = false) => {
      if (late) world.depositWindowMs = -1; // the deadline is already over when the user pays
      const created = await olaf.call("POST", "/api/deposits", { requestId: uuid() });
      world.depositWindowMs = 15 * 60_000;
      assert.equal(created.status, 201);
      const id = created.body.operation.id as string;
      world.payFromOutside(world.transfer(id)!.transfer.depositAddress, lamports);
      await sleep(60);
      const seen = await operation(olaf, id, () => true);
      assert.deepEqual([seen.phase, seen.receivedLamports, seen.amountLamports, seen.refundable], ["awaiting_deposit", null, null, false], String(lamports));
      assert.equal(world.transfer(id)!.received, null);
      world.finish(id, "expired");
      const expired = await operation(olaf, id, (candidate) => candidate.outcome === "expired");
      assert.equal(expired.amountLamports, null);
    };
    await uncredited(MIN_DEPOSIT - 1);
    await uncredited(MAX_DEPOSIT + 1);
    await uncredited(2 * SOL, true);
    assert.equal(world.balance(wallet), 0);
  });

  test("no secret reaches a list, the data file or the logs", async () => {
    const secrets = [created.recoveryCode, world.transfer(created.operation.id)!.transfer.statusSecret];
    const haystack = JSON.stringify(await alice.state()) + readFileSync(join(dir, "app.json"), "utf8") + logged.join("\n");
    for (const secret of secrets) assert.ok(!haystack.includes(secret));
    // Logs never join a deposit address or a destination to anything.
    assert.ok(!logged.join("\n").includes(world.transfer(created.operation.id)!.transfer.depositAddress));
  });
});

describe("private withdraw", () => {
  let carol: User;
  let wallet: string;

  test("the user's wallet pays the chosen amount to the deposit address, once; the request carries no amount", async () => {
    carol = await signIn("carol");
    wallet = (await carol.state()).account.walletAddress;
    world.setBalance(wallet, 5 * SOL);
    const requestId = uuid();
    const body = { amountSol: "2", destination: OUTSIDE, private: true, payoutWindow: "7d", requestId }; // a client cannot pick a window: always instant
    const [first, second] = await Promise.all([carol.call("POST", "/api/withdrawals", body), carol.call("POST", "/api/withdrawals", body)]);
    assert.equal(first.status, 201);
    const id = first.body.operation.id as string;
    assert.equal(second.body.operation.id, id);
    const fake = world.transfer(id)!.transfer;
    assert.equal(fake.destination, OUTSIDE);
    assert.equal(fake.payoutWindow, "instant");
    // The amount is the wallet payment the server builds, never a field of the transfer request.
    const input = world.calls.findLast((call) => call.name === "create")!.input as Json;
    assert.ok(!("amountLamports" in input), "createTransfer gets no amount");
    assert.equal(first.body.operation.amountLamports, 2 * SOL);
    // Nothing leaves before the wallet signed: the server only built the transaction.
    assert.deepEqual([first.body.operation.payment, second.body.operation.signRequest], [{ state: "to_sign", signature: null }, first.body.operation.signRequest]);
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 0);
    // A double click in the wallet: the same signature twice, taken once.
    const signed = await Promise.all([carol.sign(first.body.operation), carol.sign(first.body.operation)]);
    assert.deepEqual(signed.map((reply) => reply.status), [200, 200]);
    await operation(carol, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.equal((await carol.call("POST", `/api/operations/${id}/pay`)).status, 409); // "Pay now" after a payment: refused
    const sends = world.sends.filter((send) => send.from === wallet);
    assert.deepEqual(sends.map(({ to, lamports, instructions }) => ({ to, lamports, instructions })), [{ to: fake.depositAddress, lamports: 2 * SOL, instructions: 1 }]);
    assert.equal(world.balance(wallet), 3 * SOL - FEE);
    assert.equal((await operation(carol, id, (candidate) => candidate.receivedLamports !== null)).receivedLamports, 2 * SOL);
    assert.equal(world.calls.filter((call) => call.name === "create" && (call.input as Json).destination === OUTSIDE).length, 1);
    assert.match(first.body.recoveryCode ?? second.body.recoveryCode, /^[0-9a-f]{64}$/);
  });

  test("refund while refundable: the SOL comes back to the user's wallet", async () => {
    const id = (await carol.state()).operations[0].id as string;
    await operation(carol, id, (candidate) => candidate.refundable === true);
    const [one, two] = await Promise.all([carol.call("POST", `/api/operations/${id}/refund`), carol.call("POST", `/api/operations/${id}/refund`)]);
    assert.equal(one.status, 200);
    assert.ok([200, 409].includes(two.status));
    assert.equal(world.calls.filter((call) => call.name === "refund" && call.input === id).length, 1);
    await operation(carol, id, (candidate) => candidate.phase === "refunding");
    world.finish(id, "refunded");
    const refunded = await operation(carol, id, (candidate) => candidate.outcome === "refunded");
    assert.deepEqual([refunded.refundSignature, refunded.payoutSignatures], [`fake-refund-${id}`, []]);
    assert.equal(refunded.refundedLamports, 2 * SOL - FEE);
    assert.equal((await carol.state()).balanceLamports, 5 * SOL - 2 * FEE);
    assert.equal((await carol.call("POST", `/api/operations/${id}/refund`)).status, 409);
  });

  test("refused before any transfer: amount outside the range, bad address, own wallet, balance too low, dust left behind", async () => {
    const creates = world.calls.filter((call) => call.name === "create").length;
    const attempt = (patch: Json) => carol.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid(), ...patch });
    for (const amountSol of ["1.49", "100.000000001", "2,5", "abc", "1e3", ""]) {
      const reply = await attempt({ amountSol });
      assert.deepEqual([reply.status, reply.body.error.message], [400, "Amount must be 1.5 to 100 SOL."], amountSol);
    }
    assert.equal((await attempt({ destination: "not-an-address" })).body.error.message, "This is not a valid Solana address.");
    assert.equal((await attempt({ destination: wallet })).body.error.code, "own_wallet");
    assert.equal((await attempt({ amountSol: "50" })).body.error.code, "insufficient");
    assert.equal((await attempt({ amountSol: "4.9999" })).body.error.code, "keep_rent");
    assert.equal(world.calls.filter((call) => call.name === "create").length, creates);
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 1);
  });

  test("toggle off: one direct transfer to the destination, no Invisible transfer", async () => {
    const creates = world.calls.filter((call) => call.name === "create").length;
    const requestId = uuid();
    const body = { amountSol: "0.5", destination: OUTSIDE, private: false, requestId };
    const [first] = await Promise.all([carol.call("POST", "/api/withdrawals", body), carol.call("POST", "/api/withdrawals", body)]);
    assert.equal(first.status, 201);
    assert.equal(first.body.recoveryCode, null);
    assert.equal(world.sends.filter((send) => send.to === OUTSIDE).length, 0);
    assert.equal((await carol.sign(first.body.operation)).status, 200);
    await operation(carol, first.body.operation.id, (candidate) => candidate.payment?.state === "confirmed");
    const direct = world.sends.filter((send) => send.from === wallet && send.to === OUTSIDE);
    assert.deepEqual(direct.map((send) => send.lamports), [SOL / 2]);
    assert.equal(world.calls.filter((call) => call.name === "create").length, creates);
  });
});

describe("several users", () => {
  test("another user's operation looks unknown: no status, no refund, no payment, no signature", async () => {
    const owner = await signIn("carol");
    const other = await signIn("mallory");
    const id = (await owner.state()).operations.at(-1).id as string;
    assert.ok(!(await other.state()).operations.some((candidate: Json) => candidate.id === id));
    const unknown = await other.call("POST", "/api/operations/does-not-exist/refund");
    for (const action of ["refund", "pay", "signature"]) {
      const reply = await other.call("POST", `/api/operations/${id}/${action}`, { signedTransaction: "AAAA" });
      assert.equal(reply.status, 404);
      assert.deepEqual(reply.body, unknown.body);
    }
    assert.notEqual((await owner.state()).account.walletAddress, (await other.state()).account.walletAddress);
  });

  test("one person has one userId on deposits and withdrawals; two people never share one", async () => {
    const idsOf = async (name: string) => {
      const user = await signIn(name);
      const wallet = (await user.state()).account.walletAddress as string;
      world.setBalance(wallet, 10 * SOL);
      const before = world.calls.length;
      const deposit = await user.call("POST", "/api/deposits", { requestId: uuid() });
      const withdraw = await user.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
      assert.deepEqual([deposit.status, withdraw.status], [201, 201]);
      const again = await signIn(name); // a second sign-in of the same person
      world.finish(deposit.body.operation.id, "expired");
      await operation(again, deposit.body.operation.id, (candidate) => candidate.outcome === "expired");
      const third = await again.call("POST", "/api/deposits", { requestId: uuid() });
      assert.equal(third.status, 201);
      world.finish(third.body.operation.id, "expired");
      return world.calls.slice(before).filter((call) => call.name === "create").map((call) => (call.input as Json).userId as string);
    };
    const first = await idsOf("same-person");
    const second = await idsOf("other-person");
    assert.equal(first.length, 3);
    assert.equal(new Set(first).size, 1);
    assert.equal(new Set(second).size, 1);
    assert.notEqual(first[0], second[0]);
  });

  test("a change from another site, or without an origin, is refused even with a valid token", async () => {
    const { accessToken } = privy.signIn("carol");
    const creates = world.calls.filter((call) => call.name === "create").length;
    for (const origin of [undefined, "https://evil.example"]) {
      const reply = await request("POST", "/api/deposits", { authorization: `Bearer ${accessToken}`, ...(origin && { origin }) }, { requestId: uuid() });
      assert.equal(reply.status, 403);
    }
    assert.equal(world.calls.filter((call) => call.name === "create").length, creates);
  });
});

describe("restart and payments that do not land", () => {
  test("a restart keeps accounts and operations, and sends the same signed payment, not a new one", async () => {
    const dave = await signIn("dave");
    const wallet = (await dave.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "drop"; // the network loses every transaction
    const created = await dave.withdraw({ amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    const signed = await operation(dave, id, () => true);
    assert.equal(signed.payment.state, "signed");
    assert.deepEqual([signed.canPay, signed.signRequest], [false, null]); // it may still land: no second payment
    await app.stop();
    world.rpcMode = "ok";
    await boot();
    const after = await operation(dave, id, (candidate) => candidate.payment?.state === "confirmed"); // same token, same data
    assert.equal(after.payment.signature, signed.payment.signature);
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 1);
  });

  test("a restart keeps a payment that waits for its signature: the same transaction, signed after", async () => {
    const dora = await signIn("dora");
    const wallet = (await dora.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const created = await dora.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
    await app.stop();
    await boot();
    const after = await operation(dora, created.body.operation.id, () => true);
    assert.deepEqual(after.signRequest, created.body.operation.signRequest);
    assert.equal((await dora.sign(after)).status, 200);
    await operation(dora, after.id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(world.sends.filter((send) => send.from === wallet).map((send) => send.lamports), [2 * SOL]);
  });

  test("an expired payment is declared never sent only after its blockhash is dead; then one new payment", async () => {
    const erin = await signIn("erin");
    const wallet = (await erin.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "drop";
    const created = await erin.withdraw({ amountSol: "3", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    await sleep(60);
    assert.equal((await operation(erin, id, () => true)).payment.state, "signed");
    world.height += 1_000;
    const expired = await operation(erin, id, (candidate) => candidate.payment?.state === "not_sent");
    assert.equal(expired.canPay, true);
    world.rpcMode = "ok";
    // "Pay now" twice: one new transaction, answered twice.
    const [one, two] = await Promise.all([erin.call("POST", `/api/operations/${id}/pay`), erin.call("POST", `/api/operations/${id}/pay`)]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    assert.deepEqual(one.body.operation.signRequest, two.body.operation.signRequest);
    assert.notDeepEqual(one.body.operation.signRequest, created.body.operation.signRequest);
    assert.equal((await erin.sign(one.body.operation)).status, 200);
    await operation(erin, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(world.sends.filter((send) => send.from === wallet).map((send) => send.lamports), [3 * SOL]);
  });

  test("a payment that failed at 'processed' may still be replaced: no new payment until the chain settles", async () => {
    const kim = await signIn("kim");
    const wallet = (await kim.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "fail";
    world.failedConfirmation = "processed";
    const created = await kim.withdraw({ amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    await sleep(80);
    const pending = await operation(kim, id, () => true);
    assert.equal(pending.payment.state, "signed");
    assert.equal(pending.canPay, false);
    assert.equal((await kim.call("POST", `/api/operations/${id}/pay`)).status, 409);
    world.confirmFailures();
    world.rpcMode = "ok";
    assert.equal((await operation(kim, id, (candidate) => candidate.payment?.state === "failed")).canPay, true);
    const again = await kim.call("POST", `/api/operations/${id}/pay`);
    assert.equal(again.status, 200);
    assert.equal((await kim.sign(again.body.operation)).status, 200);
    await operation(kim, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(world.sends.filter((send) => send.from === wallet).map((send) => send.lamports), [2 * SOL]);
  });

  test("Pay now is refused when the deposit address already holds SOL, the chain is unreadable, or the window closed", async () => {
    const liam = await signIn("liam");
    const wallet = (await liam.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const lost = async () => {
      world.rpcMode = "drop";
      const created = await liam.withdraw({ amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
      world.height += 1_000;
      await operation(liam, created.body.operation.id, (candidate) => candidate.payment?.state === "not_sent");
      world.rpcMode = "ok";
      return created.body.operation.id as string;
    };
    const first = await lost();
    world.rpcMode = "refuse";
    assert.equal((await liam.call("POST", `/api/operations/${first}/pay`)).body.error.code, "solana_unreachable");
    world.rpcMode = "ok";
    world.setBalance(world.transfer(first)!.transfer.depositAddress, 1); // something already reached it
    assert.equal((await liam.call("POST", `/api/operations/${first}/pay`)).body.error.code, "already_paid");
    world.depositWindowMs = 5 * 60_000 + 150; // the SDK keeps a 5 min margin: this window closes at once
    const second = await lost();
    world.depositWindowMs = 15 * 60_000;
    await sleep(200);
    assert.equal((await operation(liam, second, () => true)).canPay, false);
    assert.equal((await liam.call("POST", `/api/operations/${second}/pay`)).body.error.code, "window_closed");
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 0);
  });

  test("a transfer created right before a crash is adopted at the next start, unpaid, with the amount the user chose", async () => {
    const mia = await signIn("mia");
    const wallet = (await mia.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const known = await mia.call("POST", "/api/deposits", { requestId: uuid() });
    const accountId = (world.calls.findLast((call) => call.name === "create")!.input as Json).userId as string;
    world.finish(known.body.operation.id, "expired");
    await app.stop();
    // The SDK accepted these, then the server died before writing them down. The chosen amount
    // lives only in the local metadata: the request itself carries none.
    const withdraw = (metadata: Record<string, string>) => world.transfers.create({ destination: OUTSIDE, userId: accountId, metadata: { ownerId: accountId, kind: "withdraw", requestId: uuid(), ...metadata } });
    const orphan = await withdraw({ amountLamports: String(2 * SOL) });
    const noAmount = await withdraw({});
    await world.transfers.create({ destination: OUTSIDE, userId: "x", metadata: { ownerId: "nobody", kind: "withdraw", requestId: uuid() } });
    await boot();
    const adopted = await operation(mia, orphan.transferId, (candidate) => candidate !== undefined);
    assert.deepEqual([adopted.payment, adopted.canPay, adopted.amountLamports], [null, true, 2 * SOL]);
    // Without its amount, it is never paid by guess.
    const unknown = await operation(mia, noAmount.transferId, (candidate) => candidate !== undefined);
    assert.deepEqual([unknown.canPay, unknown.amountLamports], [false, null]);
    assert.equal((await mia.call("POST", `/api/operations/${noAmount.transferId}/pay`)).status, 409);
    assert.equal((await mia.state()).operations.length, 3);
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 0);
  });

  test("RPC refused: balance hidden, withdraw refused with a sentence, nothing created or sent", async () => {
    const frank = await signIn("frank");
    world.rpcMode = "refuse";
    const creates = world.calls.filter((call) => call.name === "create").length;
    assert.equal((await frank.state()).balanceLamports, null);
    for (const isPrivate of [true, false]) {
      const reply = await frank.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: isPrivate, requestId: uuid() });
      assert.equal(reply.status, 503);
      assert.equal(reply.body.error.message, "We could not reach the Solana network. Nothing was sent. Try again in a moment.");
    }
    world.rpcMode = "ok";
    assert.equal(world.calls.filter((call) => call.name === "create").length, creates);
  });

  test("a transfer whose status cannot be read is followed again", async () => {
    const gina = await signIn("gina");
    world.failNext = { wait: "offline" };
    const created = await gina.call("POST", "/api/deposits", { requestId: uuid() });
    const id = created.body.operation.id as string;
    world.payFromOutside(created.body.operation.depositRequest.address, MIN_DEPOSIT); // the range is inclusive
    await operation(gina, id, (candidate) => candidate.phase === "processing" && !candidate.notFollowed);
    world.finish(id, "expired");
    await operation(gina, id, (candidate) => candidate.outcome === "expired");
  });
});

describe("the wallet signs in the browser", () => {
  const open = async (name: string, body: Json = {}) => {
    const user = await signIn(name);
    const wallet = (await user.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const created = await user.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid(), ...body });
    assert.equal(created.status, 201);
    return { user, wallet, op: created.body.operation as Json, sendsFrom: () => world.sends.filter((send) => send.from === wallet) };
  };
  const post = (user: User, id: string, signedTransaction: unknown) => user.call("POST", `/api/operations/${id}/signature`, { signedTransaction });

  test("only the transaction the server built, signed by the user's own wallet, is accepted and sent", async () => {
    const { user, wallet, op, sendsFrom } = await open("nina");
    const deposit = world.transfer(op.id)!.transfer.depositAddress;
    const stranger = await signIn("stranger");
    const strangerWallet = (await stranger.state()).account.walletAddress as string;
    // The very blockhash of the stored transaction: each forgery below differs by one thing only.
    const stored = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(op.signRequest.transaction, "base64")).messageBytes);
    const same = { from: wallet, to: deposit, amountLamports: 2 * SOL, blockhash: stored.lifetimeToken, lastValidBlockHeight: 2_000 };
    assert.equal(buildTransfer(same), op.signRequest.transaction);
    const forged = {
      "not a transaction": "AAAA",
      "not base64": "<script>",
      "not text": 12,
      "never signed": op.signRequest.transaction,
      "signed by another wallet": await privy.sign(stranger.accessToken, op.signRequest.transaction),
      "another amount": await privy.sign(user.accessToken, buildTransfer({ ...same, amountLamports: 2 * SOL - 1 })),
      "another destination": await privy.sign(user.accessToken, buildTransfer({ ...same, to: strangerWallet })),
      "another blockhash": await privy.sign(user.accessToken, buildTransfer({ ...same, blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi" })),
    };
    for (const [what, signedTransaction] of Object.entries(forged)) {
      const reply = await post(user, op.id, signedTransaction);
      assert.deepEqual([reply.status, reply.body.error.code], [400, "bad_signature"], what);
      assert.doesNotMatch(reply.body.error.message, RAW);
    }
    assert.equal(sendsFrom().length, 0);
    assert.equal((await operation(user, op.id, () => true)).payment.state, "to_sign");
    // The stranger cannot push the owner's signature either: the operation is not theirs.
    const right = await privy.sign(user.accessToken, op.signRequest.transaction);
    assert.equal((await post(stranger, op.id, right)).status, 404);
    assert.equal((await post(user, op.id, right)).status, 200);
    await operation(user, op.id, (candidate) => candidate.payment?.state === "confirmed");
    assert.equal((await post(user, op.id, right)).status, 200); // posted again: nothing new
    assert.deepEqual(sendsFrom().map(({ to, lamports, instructions }) => ({ to, lamports, instructions })), [{ to: deposit, lamports: 2 * SOL, instructions: 1 }]);
  });

  test("a payment nobody signs is never sent; the same transaction is offered until it can no longer land", async () => {
    const { user, op, sendsFrom } = await open("oscar");
    assert.deepEqual([op.payment.state, op.canPay], ["to_sign", false]);
    // Refused in the wallet, then "Pay now": the same bytes, so the same signature. Never a second payment.
    const again = await user.call("POST", `/api/operations/${op.id}/pay`);
    assert.deepEqual([again.status, again.body.operation.signRequest], [200, op.signRequest]);
    // The balance already counts it: no second withdrawal on the same SOL.
    assert.equal((await user.call("POST", "/api/withdrawals", { amountSol: "9", destination: OUTSIDE, private: false, requestId: uuid() })).body.error.code, "insufficient");
    await sleep(60);
    assert.equal(sendsFrom().length, 0);
    world.height += 1_000; // its blockhash is dead for good
    const expired = await operation(user, op.id, (candidate) => candidate.payment?.state === "not_sent");
    assert.deepEqual([expired.signRequest, expired.canPay], [null, true]);
    const late = await user.sign(op); // the wallet answers after all, too late
    assert.deepEqual([late.status, late.body.error.code], [409, "not_signable"]);
    assert.equal(sendsFrom().length, 0);
    const fresh = await user.call("POST", `/api/operations/${op.id}/pay`);
    assert.notDeepEqual(fresh.body.operation.signRequest, op.signRequest);
    assert.equal((await user.sign(fresh.body.operation)).status, 200);
    await operation(user, op.id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(sendsFrom().map((send) => send.lamports), [2 * SOL]);
  });

  test("looked at again before it leaves: a deposit address that got paid meanwhile, a transfer already over", async () => {
    const paid = await open("pia");
    world.setBalance(world.transfer(paid.op.id)!.transfer.depositAddress, 1); // something reached it while the wallet was open
    assert.equal((await paid.user.sign(paid.op)).body.error.code, "already_paid");
    const over = await open("quinn");
    world.finish(over.op.id, "expired");
    await operation(over.user, over.op.id, (candidate) => candidate.outcome === "expired");
    assert.equal((await over.user.sign(over.op)).body.error.code, "not_signable");
    const unreadable = await open("rosa");
    world.rpcMode = "refuse";
    assert.equal((await unreadable.user.sign(unreadable.op)).body.error.code, "solana_unreachable");
    world.rpcMode = "ok";
    assert.equal((await unreadable.user.sign(unreadable.op)).status, 200); // nothing was lost: the same signature goes through
    assert.deepEqual([paid.sendsFrom().length, over.sendsFrom().length], [0, 0]);
  });

  test("toggle off: a direct withdrawal nobody signs expires unsent", async () => {
    const { user, op, sendsFrom } = await open("sven", { private: false, amountSol: "1" });
    assert.deepEqual([op.private, op.payment.state, op.canPay], [false, "to_sign", false]);
    world.height += 1_000;
    const expired = await operation(user, op.id, (candidate) => candidate.payment?.state === "not_sent");
    assert.deepEqual([expired.signRequest, expired.canPay], [null, false]);
    assert.equal((await user.sign(op)).status, 409);
    assert.equal(sendsFrom().length, 0);
  });

  test("no key and no signature request reaches the data file or the logs", async () => {
    const haystack = readFileSync(join(dir, "app.json"), "utf8");
    assert.doesNotMatch(haystack, /walletSecret|privateKey|secretKey|accessToken|fake-privy\./);
    assert.ok(!logged.join("\n").includes("fake-privy."));
  });
});

describe("errors and the Recovery Code", () => {
  test("every SDK error becomes a sentence without codes or lamports", async () => {
    const hank = await signIn("hank");
    const sentences = new Set<string>();
    for (const name of Object.keys(FAKE_ERRORS) as FakeErrorName[]) {
      world.failNext = { create: name };
      const reply = await hank.call("POST", "/api/deposits", { requestId: uuid() });
      assert.ok(reply.status >= 400, name);
      assert.doesNotMatch(reply.body.error.message, RAW, name);
      sentences.add(reply.body.error.message);
    }
    assert.ok(sentences.has("Too many transfers are waiting right now. Please try again in a few minutes."));
    assert.ok(sentences.has("We could not verify the service. Nothing was sent."));
    assert.equal((await hank.state()).operations.length, 0);
  });

  test("the Recovery Code alone refunds, from any account; a wrong one gets a sentence", async () => {
    const ivy = await signIn("ivy");
    const created = await ivy.call("POST", "/api/deposits", { requestId: uuid() });
    world.payFromOutside(created.body.operation.depositRequest.address, 2 * SOL);
    await operation(ivy, created.body.operation.id, (candidate) => candidate.refundable);
    const stranger = await signIn("jack");
    const bad = await stranger.call("POST", "/api/refunds", { recoveryCode: "nope" });
    assert.equal(bad.body.error.message, "This Recovery Code is not valid. Check it and try again.");
    world.failNext = { refund: "refundRefused" };
    assert.equal((await stranger.call("POST", "/api/refunds", { recoveryCode: created.body.recoveryCode })).body.error.message, "This transfer cannot be refunded now.");
    const accepted = await stranger.call("POST", "/api/refunds", { recoveryCode: created.body.recoveryCode });
    assert.equal(accepted.status, 200);
    assert.doesNotMatch(accepted.body.message, RAW);
    await operation(ivy, created.body.operation.id, (candidate) => candidate.phase === "refunding");
    assert.ok(!logged.join("\n").includes(created.body.recoveryCode));
  });
});
