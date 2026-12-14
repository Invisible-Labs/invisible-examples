// Settings and secrets, read once at startup. A secret is never logged and never sent to the browser.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Names this app in the hash of your user ids. Never change it once a real transfer exists. */
export const APP_NAMESPACE = "deposit-withdraw.invisible-examples";
export const NETWORK = "mainnet";
// A public endpoint, shared and rate limited: set SOLANA_RPC_URL to your own provider for real use.
const PUBLIC_RPC_URL = "https://solana-rpc.publicnode.com";
const KEY_BYTES = 32;
const MIN_USER_ID_SECRET_BYTES = 32;
const DEFAULT_PORT = 8787;
const DEFAULT_WEB_ORIGINS = "http://localhost:5180,http://127.0.0.1:5180";
const LOOPBACK_HOST = "127.0.0.1";
const DEMO_SECRETS_FILE = "demo-secrets.json";
const SECRET_NAMES = ["STORAGE_KEY", "USER_ID_SECRET", "WALLET_KEY"] as const;

export type Config = {
  dataDir: string;
  host: string;
  port: number;
  /** Pages allowed to call the API with the session cookie. */
  webOrigins: readonly string[];
  rpcUrl: string;
  /** Encrypts the SDK transfer records (with their Recovery Codes) on disk. */
  storageKey: Buffer;
  /** Keys the hash of the account ids. Its own secret, never rotated. */
  userIdSecret: string;
  /** Encrypts the simulated wallet keys on disk. Gone once you use a wallet provider. */
  walletKey: Buffer;
  coordinatorUrl: string | undefined;
};

export class ConfigError extends Error {}

type Secrets = Record<(typeof SECRET_NAMES)[number], string>;

/**
 * The three secrets come from your secret store, outside DATA_DIR. Only DEMO_MODE=true generates
 * them into DATA_DIR, so a first local run needs no setting.
 */
function loadSecrets(env: NodeJS.ProcessEnv, dataDir: string): Secrets {
  if (SECRET_NAMES.every((name) => env[name])) {
    return { STORAGE_KEY: env.STORAGE_KEY!, USER_ID_SECRET: env.USER_ID_SECRET!, WALLET_KEY: env.WALLET_KEY! };
  }
  // Two secrets out of three is a mistake, not a demo: never replace real secrets silently.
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
  // The demo sign-in has no password, so this example only listens on this machine.
  const host = env.HOST || LOOPBACK_HOST;
  if (host !== LOOPBACK_HOST && host !== "localhost" && host !== "::1") {
    throw new ConfigError("HOST must stay on loopback: the demo sign-in has no password. Replace server/accounts.ts before you expose this server");
  }
  const port = Number(env.PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new ConfigError("PORT must be a port number");

  const secrets = loadSecrets(env, dataDir);
  // Checked here: the SDK would refuse a short secret only at the first transfer.
  const userIdSecret = secrets.USER_ID_SECRET;
  if (Buffer.byteLength(userIdSecret, "utf8") < MIN_USER_ID_SECRET_BYTES || userIdSecret.trim() !== userIdSecret) {
    throw new ConfigError(`USER_ID_SECRET must be at least ${MIN_USER_ID_SECRET_BYTES} bytes, without leading or trailing whitespace (openssl rand -base64 32)`);
  }
  const distinct = new Set([secrets.STORAGE_KEY, secrets.USER_ID_SECRET, secrets.WALLET_KEY]);
  if (distinct.size !== SECRET_NAMES.length) throw new ConfigError(`${SECRET_NAMES.join(", ")} must be three different secrets`);

  return {
    dataDir,
    host,
    port,
    webOrigins: (env.WEB_ORIGIN || DEFAULT_WEB_ORIGINS).split(",").map((origin) => origin.trim()).filter(Boolean),
    rpcUrl: env.SOLANA_RPC_URL || PUBLIC_RPC_URL,
    storageKey: key("STORAGE_KEY", secrets.STORAGE_KEY),
    userIdSecret,
    walletKey: key("WALLET_KEY", secrets.WALLET_KEY),
    coordinatorUrl: env.INVISIBLE_COORDINATOR_URL || undefined,
  };
}
