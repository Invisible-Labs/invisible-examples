// server/privy.ts with the real @privy-io/node library, against a local stand-in for Privy's API:
// tokens signed here with a P-256 key, the app's key set and the user lookup served on this
// machine. No Privy app, no network. Run: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { connectPrivy, InvalidAccessToken, type PrivyGateway } from "../server/privy.ts";

const APP_ID = "cmtestappid00000000000000";
const USER_ID = "did:privy:cmtestuser0000000000000001";
const KEY_ID = "test-key";
const ISSUER = "privy.io";
const HOUR_S = 3_600;
const HTTP = { ok: 200, notFound: 404, down: 503 } as const;
const WALLET = { solanaFirst: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", solanaSecond: "9AoZdQrrYyW5iS8e6EYQTG4QoaDbj5iCN7M2zP5tayRH", outside: "SysvarRent111111111111111111111111111111111" };

const privyKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const otherKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const nowS = () => Math.floor(Date.now() / 1_000);

/** A token as Privy issues it: ES256, `sub` the user, `aud` the app, `iss` privy.io, `sid` the session. */
function token(claims: Record<string, unknown> = {}, key: KeyObject = privyKey.privateKey): string {
  const body = `${base64url({ alg: "ES256", typ: "JWT", kid: KEY_ID })}.${base64url({ sub: USER_ID, aud: APP_ID, iss: ISSUER, sid: "session", iat: nowS(), exp: nowS() + HOUR_S, ...claims })}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

const embedded = (chain: string, address: string, index: number) => ({ type: "wallet", chain_type: chain, wallet_client_type: "privy", connector_type: "embedded", address, wallet_index: index });
let linkedAccounts: object[] = [];
let down = false;
const asked: string[] = [];
let api: Server;
let apiUrl: string;
let privy: PrivyGateway;

before(async () => {
  api = createServer((request, response) => {
    asked.push(`${request.method} ${request.url} ${request.headers.authorization ? "with app credentials" : "anonymous"}`);
    const answer = (status: number, body: object) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (down) return answer(HTTP.down, { error: "down" });
    if (request.url === `/v1/apps/${APP_ID}/jwks.json`) return answer(HTTP.ok, { keys: [{ ...privyKey.publicKey.export({ format: "jwk" }), kid: KEY_ID, alg: "ES256", use: "sig" }] });
    if (request.url === `/v1/users/${encodeURIComponent(USER_ID)}` || request.url === `/v1/users/${USER_ID}`) return answer(HTTP.ok, { id: USER_ID, created_at: 0, has_accepted_terms: true, is_guest: false, mfa_methods: [], linked_accounts: linkedAccounts });
    answer(HTTP.notFound, { error: "not found" });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  privy = connectPrivy({ appId: APP_ID, appSecret: "test-app-secret", verificationKey: undefined, apiUrl });
  console.warn = () => undefined;
});
after(() => new Promise((resolve) => api.close(resolve)));

describe("the Privy library, as server/privy.ts uses it", () => {
  test("a token Privy signed for this app gives the user id", async () => {
    assert.equal(await privy.verifyAccessToken(token()), USER_ID);
    assert.ok(asked.some((line) => line.startsWith(`GET /v1/apps/${APP_ID}/jwks.json`)));
  });

  test("expired, another app, another issuer, another key, no user, altered or not a token: refused", async () => {
    const [header, payload, signature] = token().split(".") as [string, string, string];
    const refusedTokens = {
      expired: token({ iat: nowS() - 2 * HOUR_S, exp: nowS() - HOUR_S }),
      "another app": token({ aud: "cmanotherapp0000000000000" }),
      "another issuer": token({ iss: "evil.example" }),
      "signed with another key": token({}, otherKey.privateKey),
      "no user": token({ sub: undefined }),
      "payload altered": `${header}.${base64url({ sub: "did:privy:someone-else", aud: APP_ID, iss: ISSUER, sid: "session", iat: nowS(), exp: nowS() + HOUR_S })}.${signature}`,
      "unsigned (alg none)": `${base64url({ alg: "none", typ: "JWT" })}.${payload}.`,
      "not a token": "hello",
    };
    for (const [what, value] of Object.entries(refusedTokens)) {
      await assert.rejects(privy.verifyAccessToken(value), InvalidAccessToken, what);
    }
  });

  test("with the verification key, tokens are verified with no call to Privy", async () => {
    const offline = connectPrivy({
      appId: APP_ID, appSecret: "test-app-secret", apiUrl: "http://127.0.0.1:9",
      verificationKey: privyKey.publicKey.export({ format: "pem", type: "spki" }).toString(),
    });
    assert.equal(await offline.verifyAccessToken(token()), USER_ID);
    await assert.rejects(offline.verifyAccessToken(token({}, otherKey.privateKey)), InvalidAccessToken);
  });

  test("the wallet is the user's embedded Solana wallet with the lowest index; nothing else counts", async () => {
    linkedAccounts = [
      { type: "email", address: "user@example.com" },
      { type: "wallet", chain_type: "solana", wallet_client_type: "phantom", connector_type: "injected", address: WALLET.outside },
      embedded("ethereum", "0x0000000000000000000000000000000000000001", 0),
      embedded("solana", WALLET.solanaSecond, 1),
      embedded("solana", WALLET.solanaFirst, 0),
    ];
    assert.equal(await privy.embeddedSolanaWallet(USER_ID), WALLET.solanaFirst);
    assert.ok(asked.some((line) => line.includes("/v1/users/") && line.endsWith("with app credentials")));
    linkedAccounts = linkedAccounts.slice(0, 3); // an outside Solana wallet and an embedded Ethereum one only
    assert.equal(await privy.embeddedSolanaWallet(USER_ID), null);
  });

  test("Privy unreachable: the wallet lookup fails as an error, never as 'no wallet'", async () => {
    down = true;
    await assert.rejects(privy.embeddedSolanaWallet(USER_ID), (error: Error) => !(error instanceof InvalidAccessToken));
    down = false;
  });
});
