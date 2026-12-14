// The real server against the scripted world of fakes.ts: no network, no SOL. Run: npm test
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startApp } from "../server/app.ts";
import { ConfigError, loadConfig } from "../server/config.ts";
import { solanaRpc } from "../server/solanaRpc.ts";
import { FAKE_ERRORS, FakeWorld, type FakeErrorName } from "./fakes.ts";

const ORIGIN = "http://localhost:5180";
const SOL = 1_000_000_000;
const FEE = 5_000;
const OUTSIDE = "SysvarRent111111111111111111111111111111111";
const FAST = { settlePollMs: 10, rewatchMs: 10, depositSeenPollMs: 10, balanceTtlMs: 0 };
// Nothing a user reads may look like this: codes, lamport counts, serialized objects.
const RAW = /object Object|REJECTED|ERR_|INVALID_|RETRYABLE|NOISE_|awaiting_deposit|undefined|\d{7,}/;
const uuid = () => crypto.randomUUID();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Json = Record<string, any>;
type User = { call: (method: string, path: string, body?: Json) => Promise<{ status: number; body: Json }>; state: () => Promise<Json> };

let dir: string;
let world: FakeWorld;
let rpcUrl: string;
let app: { port: number; stop: () => Promise<void> };
const logged: string[] = [];

async function boot(): Promise<void> {
  const config = loadConfig({ DEMO_MODE: "true", DATA_DIR: dir, PORT: "0", WEB_ORIGIN: ORIGIN });
  app = await startApp({ config, transfers: world.transfers, rpc: solanaRpc(rpcUrl), environment: "fake", timings: FAST });
}

/** A signed-in browser: keeps its cookie, sends the page's origin. */
async function signIn(name: string): Promise<User> {
  let cookie = "";
  const call: User["call"] = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${app.port}${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0]!;
    return { status: response.status, body: (await response.json()) as Json };
  };
  assert.equal((await call("POST", "/api/session", { name })).status, 200);
  return { call, state: async () => (await call("GET", "/api/state")).body };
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
  const base = { STORAGE_KEY: Buffer.alloc(32, 1).toString("base64"), WALLET_KEY: Buffer.alloc(32, 2).toString("base64"), USER_ID_SECRET: "x".repeat(32) };
  test("refuses a short USER_ID_SECRET, a non-loopback host, missing or reused secrets", () => {
    assert.throws(() => loadConfig({ ...base, USER_ID_SECRET: "tooshort10" }), ConfigError);
    assert.throws(() => loadConfig({ ...base, USER_ID_SECRET: `${"x".repeat(32)}\n` }), ConfigError);
    assert.throws(() => loadConfig({ ...base, HOST: "0.0.0.0" }), ConfigError);
    assert.throws(() => loadConfig({}), ConfigError);
    assert.throws(() => loadConfig({ ...base, WALLET_KEY: base.STORAGE_KEY }), ConfigError);
    assert.equal(loadConfig(base).userIdSecret, base.USER_ID_SECRET);
  });
});

describe("private deposit", () => {
  let alice: User;
  let created: Json;
  const requestId = uuid();

  test("a double click opens one transfer, to the user's wallet, with the account id as userId", async () => {
    alice = await signIn("alice");
    const wallet = (await alice.state()).account.walletAddress as string;
    world.createDelayMs = 50;
    const [first, second] = await Promise.all([
      alice.call("POST", "/api/deposits", { amountSol: "2", requestId }),
      alice.call("POST", "/api/deposits", { amountSol: "2", requestId }),
    ]);
    world.createDelayMs = 0;
    const creates = world.calls.filter((call) => call.name === "create");
    assert.equal(creates.length, 1);
    const input = creates[0]!.input as Json;
    assert.equal(input.destination, wallet);
    assert.equal(input.amountLamports, 2 * SOL);
    assert.match(input.userId, /^[0-9a-f-]{36}$/); // the random account id: not the name, not the wallet
    assert.equal(first.status, 201);
    assert.equal(first.body.operation.id, second.body.operation.id);
    // The Recovery Code is answered once.
    assert.deepEqual([first.body.recoveryCode, second.body.recoveryCode].filter(Boolean).length, 1);
    created = first.body.recoveryCode ? first.body : second.body;
    assert.match(created.recoveryCode, /^[0-9a-f]{64}$/);
    // The page gets the one-time address, never the wallet address, for this deposit.
    assert.notEqual(created.operation.depositRequest.address, wallet);
    assert.ok(created.operation.depositRequest.remainingMs > 0);
  });

  test("a second private deposit waits for the first one", async () => {
    const again = await alice.call("POST", "/api/deposits", { amountSol: "3", requestId: uuid() });
    assert.equal(again.status, 409);
    assert.equal(world.calls.filter((call) => call.name === "create").length, 1);
  });

  test("amounts outside 1.5 to 100 SOL are refused with a sentence, before any transfer", async () => {
    const bob = await signIn("amounts");
    for (const amountSol of ["1.49", "100.000000001", "2,5", "abc", "1e3", ""]) {
      const reply = await bob.call("POST", "/api/deposits", { amountSol, requestId: uuid() });
      assert.equal(reply.status, 400, amountSol);
      assert.equal(reply.body.error.message, "Amount must be 1.5 to 100 SOL.");
    }
    assert.equal(world.calls.filter((call) => call.name === "create").length, 1);
  });

  test("the payment hides the request; paid credits the wallet once with what arrived", async () => {
    const id = created.operation.id as string;
    world.payFromOutside(created.operation.depositRequest.address, 2 * SOL);
    const processing = await operation(alice, id, (candidate) => candidate.phase === "processing");
    assert.equal(processing.depositRequest, null);
    assert.equal(processing.refundable, true);
    world.advance(id, { refundable: false, paidLamports: SOL }); // first part of an instant payout
    assert.equal((await operation(alice, id, (candidate) => candidate.paidLamports === SOL)).outcome, null);
    world.finish(id, "paid");
    const paid = await operation(alice, id, (candidate) => candidate.outcome === "paid");
    assert.equal(paid.paidLamports, 2 * SOL - 10_000_000);
    assert.equal((await alice.state()).balanceLamports, paid.paidLamports);
    world.finish(id, "paid"); // a repeated outcome changes nothing
    assert.equal((await alice.state()).balanceLamports, paid.paidLamports);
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

  test("the wallet in the app pays the exact amount to the deposit address, once", async () => {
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
    await operation(carol, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.equal((await carol.call("POST", `/api/operations/${id}/pay`)).status, 409); // "Pay now" after a payment: refused
    const sends = world.sends.filter((send) => send.from === wallet);
    assert.deepEqual(sends.map(({ to, lamports, instructions }) => ({ to, lamports, instructions })), [{ to: fake.depositAddress, lamports: 2 * SOL, instructions: 1 }]);
    assert.equal(world.balance(wallet), 3 * SOL - FEE);
    assert.equal(world.calls.filter((call) => call.name === "create" && (call.input as Json).destination === OUTSIDE).length, 1);
    assert.match(first.body.recoveryCode ?? second.body.recoveryCode, /^[0-9a-f]{64}$/);
  });

  test("refund while refundable: the SOL comes back to the wallet in the app", async () => {
    const id = (await carol.state()).operations[0].id as string;
    await operation(carol, id, (candidate) => candidate.refundable === true);
    const [one, two] = await Promise.all([carol.call("POST", `/api/operations/${id}/refund`), carol.call("POST", `/api/operations/${id}/refund`)]);
    assert.equal(one.status, 200);
    assert.ok([200, 409].includes(two.status));
    assert.equal(world.calls.filter((call) => call.name === "refund" && call.input === id).length, 1);
    await operation(carol, id, (candidate) => candidate.phase === "refunding");
    world.finish(id, "refunded");
    const refunded = await operation(carol, id, (candidate) => candidate.outcome === "refunded");
    assert.equal(refunded.refundedLamports, 2 * SOL - FEE);
    assert.equal((await carol.state()).balanceLamports, 5 * SOL - 2 * FEE);
    assert.equal((await carol.call("POST", `/api/operations/${id}/refund`)).status, 409);
  });

  test("refused before any transfer: bad address, own wallet, balance too low, dust left behind", async () => {
    const creates = world.calls.filter((call) => call.name === "create").length;
    const attempt = (patch: Json) => carol.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid(), ...patch });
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
    await operation(carol, first.body.operation.id, (candidate) => candidate.payment?.state === "confirmed");
    const direct = world.sends.filter((send) => send.from === wallet && send.to === OUTSIDE);
    assert.deepEqual(direct.map((send) => send.lamports), [SOL / 2]);
    assert.equal(world.calls.filter((call) => call.name === "create").length, creates);
  });
});

describe("several users", () => {
  test("another user's operation looks unknown: no status, no refund, no payment", async () => {
    const owner = await signIn("carol");
    const other = await signIn("mallory");
    const id = (await owner.state()).operations.at(-1).id as string;
    assert.ok(!(await other.state()).operations.some((candidate: Json) => candidate.id === id));
    const unknown = await other.call("POST", "/api/operations/does-not-exist/refund");
    for (const action of ["refund", "pay"]) {
      const reply = await other.call("POST", `/api/operations/${id}/${action}`);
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
      const deposit = await user.call("POST", "/api/deposits", { amountSol: "2", requestId: uuid() });
      const withdraw = await user.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
      assert.deepEqual([deposit.status, withdraw.status], [201, 201]);
      const again = await signIn(name); // a second session of the same account
      world.finish(deposit.body.operation.id, "expired");
      await operation(again, deposit.body.operation.id, (candidate) => candidate.outcome === "expired");
      const third = await again.call("POST", "/api/deposits", { amountSol: "2", requestId: uuid() });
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

  test("no session, a request from another site, or one without an origin, is refused", async () => {
    const noOrigin = await fetch(`http://127.0.0.1:${app.port}/api/session`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"name":"carol"}' });
    assert.equal(noOrigin.status, 403);
    const anonymous = await fetch(`http://127.0.0.1:${app.port}/api/state`);
    assert.equal(anonymous.status, 401);
    const foreign = await fetch(`http://127.0.0.1:${app.port}/api/session`, {
      method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: '{"name":"carol"}',
    });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get("set-cookie"), null);
  });
});

describe("restart and payments that do not land", () => {
  test("a restart keeps sessions and operations, and sends the same signed payment, not a new one", async () => {
    const dave = await signIn("dave");
    const wallet = (await dave.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "drop"; // the network loses every transaction
    const created = await dave.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    assert.equal(created.body.operation.payment.state, "signed");
    assert.equal(created.body.operation.canPay, false); // it may still land: no second payment
    await app.stop();
    world.rpcMode = "ok";
    await boot();
    const after = await operation(dave, id, (candidate) => candidate.payment?.state === "confirmed"); // same cookie, same data
    assert.equal(after.payment.signature, created.body.operation.payment.signature);
    assert.equal(world.sends.filter((send) => send.from === wallet).length, 1);
  });

  test("an expired payment is declared never sent only after its blockhash is dead; then one new payment", async () => {
    const erin = await signIn("erin");
    const wallet = (await erin.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "drop";
    const created = await erin.call("POST", "/api/withdrawals", { amountSol: "3", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    await sleep(60);
    assert.equal((await operation(erin, id, () => true)).payment.state, "signed");
    world.height += 1_000;
    const expired = await operation(erin, id, (candidate) => candidate.payment?.state === "not_sent");
    assert.equal(expired.canPay, true);
    world.rpcMode = "ok";
    const [one, two] = await Promise.all([erin.call("POST", `/api/operations/${id}/pay`), erin.call("POST", `/api/operations/${id}/pay`)]);
    assert.deepEqual([one.status, two.status].sort(), [200, 409]);
    await operation(erin, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(world.sends.filter((send) => send.from === wallet).map((send) => send.lamports), [3 * SOL]);
  });

  test("a payment that failed at 'processed' may still be replaced: no new payment until the chain settles", async () => {
    const kim = await signIn("kim");
    const wallet = (await kim.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    world.rpcMode = "fail";
    world.failedConfirmation = "processed";
    const created = await kim.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
    const id = created.body.operation.id as string;
    await sleep(80);
    const pending = await operation(kim, id, () => true);
    assert.equal(pending.payment.state, "signed");
    assert.equal(pending.canPay, false);
    assert.equal((await kim.call("POST", `/api/operations/${id}/pay`)).status, 409);
    world.confirmFailures();
    world.rpcMode = "ok";
    assert.equal((await operation(kim, id, (candidate) => candidate.payment?.state === "failed")).canPay, true);
    assert.equal((await kim.call("POST", `/api/operations/${id}/pay`)).status, 200);
    await operation(kim, id, (candidate) => candidate.payment?.state === "confirmed");
    assert.deepEqual(world.sends.filter((send) => send.from === wallet).map((send) => send.lamports), [2 * SOL]);
  });

  test("Pay now is refused when the deposit address already holds SOL, the chain is unreadable, or the window closed", async () => {
    const liam = await signIn("liam");
    const wallet = (await liam.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const lost = async () => {
      world.rpcMode = "drop";
      const created = await liam.call("POST", "/api/withdrawals", { amountSol: "2", destination: OUTSIDE, private: true, requestId: uuid() });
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

  test("a transfer created right before a crash is adopted at the next start, unpaid", async () => {
    const mia = await signIn("mia");
    const wallet = (await mia.state()).account.walletAddress as string;
    world.setBalance(wallet, 10 * SOL);
    const known = await mia.call("POST", "/api/deposits", { amountSol: "2", requestId: uuid() });
    const accountId = (world.calls.findLast((call) => call.name === "create")!.input as Json).userId as string;
    world.finish(known.body.operation.id, "expired");
    await app.stop();
    // The SDK accepted these, then the server died before writing them down.
    const orphan = await world.transfers.create({ amountLamports: 2 * SOL, destination: OUTSIDE, userId: accountId, metadata: { ownerId: accountId, kind: "withdraw", requestId: uuid() } });
    await world.transfers.create({ amountLamports: 2 * SOL, destination: OUTSIDE, userId: "x", metadata: { ownerId: "nobody", kind: "withdraw", requestId: uuid() } });
    await boot();
    const adopted = await operation(mia, orphan.transferId, (candidate) => candidate !== undefined);
    assert.equal(adopted.payment, null);
    assert.equal(adopted.canPay, true);
    assert.equal((await mia.state()).operations.length, 2);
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
    const created = await gina.call("POST", "/api/deposits", { amountSol: "1.5", requestId: uuid() });
    const id = created.body.operation.id as string;
    world.payFromOutside(created.body.operation.depositRequest.address, 1.5 * SOL);
    await operation(gina, id, (candidate) => candidate.phase === "processing" && !candidate.notFollowed);
    world.finish(id, "expired");
    await operation(gina, id, (candidate) => candidate.outcome === "expired");
  });
});

describe("errors and the Recovery Code", () => {
  test("every SDK error becomes a sentence without codes or lamports", async () => {
    const hank = await signIn("hank");
    const sentences = new Set<string>();
    for (const name of Object.keys(FAKE_ERRORS) as FakeErrorName[]) {
      world.failNext = { create: name };
      const reply = await hank.call("POST", "/api/deposits", { amountSol: "2", requestId: uuid() });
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
    const created = await ivy.call("POST", "/api/deposits", { amountSol: "2", requestId: uuid() });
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
