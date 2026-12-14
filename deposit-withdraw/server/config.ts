// Settings and secrets, read once at startup. A secret is never logged and never sent to the browser.
import { createPublicKey, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PrivySettings } from "./privy.ts";

/** Names this app in the hash of your user ids. Never change it once a real transfer exists. */
export const APP_NAMESPACE = "deposit-withdraw.invisible-examples";
export const NETWORK = "mainnet";
// A public endpoint, shared and rate limited: set SOLANA_RPC_URL to your own provider for real use.
export const PUBLIC_RPC_URL = "https://solana-rpc.publicnode.com";
const KEY_BYTES = 32;
const MIN_USER_ID_SECRET_BYTES = 32;
const DEFAULT_PORT = 8787;
const DEFAULT_WEB_ORIGINS = "http://localhost:5180,http://127.0.0.1:5180";
const LOOPBACK_HOST = "127.0.0.1";
const DEMO_SECRETS_FILE = "demo-secrets.json";
const SECRET_NAMES = ["STORAGE_KEY", "USER_ID_SECRET"] as const;
const PRIVY_DASHBOARD = "https://dashboard.privy.io";
/** Privy's React SDK refuses to start with an App ID of any other length. */
const PRIVY_APP_ID_LENGTH = 25;

export type Config = {
  dataDir: string;
  host: string;
  port: number;
  /** Pages allowed to call the API. */
  webOrigins: readonly string[];
  /** Used by the server only. It can hold an API key: it is never sent to the browser. */
  rpcUrl: string;
  /** Sent to the browser, for the wallet's confirmation screen. Never a URL with a private key. */
  walletRpcUrl: string;
  /** Encrypts the SDK transfer records (with their Recovery Codes) on disk. */
  storageKey: Buffer;
  /** Keys the hash of the account ids. Its own secret, never rotated. */
  userIdSecret: string;
  coordinatorUrl: string | undefined;
};

export class ConfigError extends Error {}

type Secrets = Record<(typeof SECRET_NAMES)[number], string>;

/**
 * The two secrets come from your secret store, outside DATA_DIR. Only DEMO_MODE=true generates
 * them into DATA_DIR, so a first local run needs no setting.
 */
function loadSecrets(env: NodeJS.ProcessEnv, dataDir: string): Secrets {
  if (SECRET_NAMES.every((name) => env[name])) {
    return { STORAGE_KEY: env.STORAGE_KEY!, USER_ID_SECRET: env.USER_ID_SECRET! };
  }
  // One secret out of two is a mistake, not a demo: never replace real secrets silently.
  const given = SECRET_NAMES.filter((name) => env[name]);
  if (given.length > 0) throw new ConfigError(`${SECRET_NAMES.filter((name) => !env[name]).join(", ")} missing: set all of ${SECRET_NAMES.join(", ")}`);
  if (env.DEMO_MODE !== "true") {
    throw new ConfigError(`set ${SECRET_NAMES.join(", ")} (openssl rand -base64 32 for each), or DEMO_MODE=true for a first local run`);
  }
  console.warn("DEMO_MODE: secrets are generated inside DATA_DIR. Never do this with real users.");
  const file = join(dataDir, DEMO_SECRETS_FILE);
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const fresh = Object.fromEntries(SECRET_NAMES.map((name) => [name, randomBytes(KEY_BYTES).toString("base64")]));
    writeFileSync(file, JSON.stringify(fresh), { mode: 0o600, flag: "wx" });
  }
  const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Secrets>;
  for (const name of SECRET_NAMES) {
    if (!saved[name]) throw new ConfigError(`${file} has no ${name}`);
  }
  return saved as Secrets;
}

function key(name: string, base64: string): Buffer {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length !== KEY_BYTES) throw new ConfigError(`${name} must be ${KEY_BYTES} bytes in base64 (openssl rand -base64 32)`);
  return bytes;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = env.DATA_DIR || "./data";
  // This machine only, unless you say otherwise: put a TLS reverse proxy in front before you do.
  const host = env.HOST || LOOPBACK_HOST;
  const loopback = host === LOOPBACK_HOST || host === "localhost" || host === "::1";
  if (!loopback && env.DEMO_MODE === "true") throw new ConfigError("DEMO_MODE=true keeps its secrets on disk: it only runs on this machine. Set STORAGE_KEY and USER_ID_SECRET before you change HOST");
  const port = Number(env.PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new ConfigError("PORT must be a port number");

  const secrets = loadSecrets(env, dataDir);
  // Checked here: the SDK would refuse a short secret only at the first transfer.
  const userIdSecret = secrets.USER_ID_SECRET;
  if (Buffer.byteLength(userIdSecret, "utf8") < MIN_USER_ID_SECRET_BYTES || userIdSecret.trim() !== userIdSecret) {
    throw new ConfigError(`USER_ID_SECRET must be at least ${MIN_USER_ID_SECRET_BYTES} bytes, without leading or trailing whitespace (openssl rand -base64 32)`);
  }
  if (secrets.STORAGE_KEY === secrets.USER_ID_SECRET) throw new ConfigError(`${SECRET_NAMES.join(" and ")} must be two different secrets`);

  return {
    dataDir,
    host,
    port,
    webOrigins: (env.WEB_ORIGIN || DEFAULT_WEB_ORIGINS).split(",").map((origin) => origin.trim()).filter(Boolean),
    rpcUrl: env.SOLANA_RPC_URL || PUBLIC_RPC_URL,
    walletRpcUrl: env.WALLET_RPC_URL || PUBLIC_RPC_URL,
    storageKey: key("STORAGE_KEY", secrets.STORAGE_KEY),
    userIdSecret,
    coordinatorUrl: env.INVISIBLE_COORDINATOR_URL || undefined,
  };
}

/**
 * The Privy app this server signs users in with. Required for the real server: without it nobody
 * can sign in, so the start is refused with what to set. `npm run start:fake` needs none.
 */
export function loadPrivySettings(env: NodeJS.ProcessEnv = process.env): PrivySettings {
  const appId = env.PRIVY_APP_ID?.trim();
  const appSecret = env.PRIVY_APP_SECRET?.trim();
  const missing = [!appId && "PRIVY_APP_ID", !appSecret && "PRIVY_APP_SECRET"].filter(Boolean);
  if (!appId || !appSecret) {
    throw new ConfigError(
      `${missing.join(" and ")} missing. Create an app on ${PRIVY_DASHBOARD}, then copy its App ID and App Secret ` +
        "(Configuration > App settings > Basics) into .env. See the README, \"Set up Privy\". To look at the screens without a Privy app: npm run start:fake",
    );
  }
  // An App Secret pasted as the App ID would be sent to every browser: refuse the obvious mix-ups.
  if (appId === appSecret) throw new ConfigError("PRIVY_APP_ID and PRIVY_APP_SECRET are the same value: check both");
  if (appId.length !== PRIVY_APP_ID_LENGTH) {
    throw new ConfigError(`PRIVY_APP_ID does not look like a Privy App ID (${PRIVY_APP_ID_LENGTH} characters). Copy it again from ${PRIVY_DASHBOARD}; the App Secret goes in PRIVY_APP_SECRET`);
  }
  // The dashboard shows the key on several lines; an .env file holds it on one, with \n.
  const verificationKey = env.PRIVY_VERIFICATION_KEY?.trim().replaceAll("\\n", "\n") || undefined;
  if (verificationKey !== undefined) {
    // A key that cannot be read would refuse every user at their first request: stop now instead.
    try {
      createPublicKey(verificationKey);
    } catch {
      throw new ConfigError("PRIVY_VERIFICATION_KEY is not a public key. Copy it again from the Privy dashboard, on one line with \\n, or remove it");
    }
  }
  return { appId, appSecret, verificationKey };
}
