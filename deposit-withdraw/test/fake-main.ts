// `npm run start:fake`: the real server and page, with the scripted world of fakes.ts instead of
// Mainnet. No network, no SOL. New wallets hold 5 fake SOL, an imaginary outside wallet pays each
// private deposit after 20 seconds, and transfers finish by themselves.
//
// FAKE_CONTROL=1 (tests that drive a browser) turns that automation off and opens POST /control
// on the fake RPC port, to script each step.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { solanaRpc } from "../server/solanaRpc.ts";
import { FakeWorld } from "./fakes.ts";

const dataDir = process.env.DATA_DIR || "./data-fake";
const FAKE_RPC_PORT = Number(process.env.FAKE_RPC_PORT || 8899);
mkdirSync(dataDir, { recursive: true });

const world = new FakeWorld(join(dataDir, "fake-world.json"));
world.auto = process.env.FAKE_CONTROL !== "1";
const rpcUrl = await world.listen(FAKE_RPC_PORT, world.auto ? undefined : control);
const config = loadConfig({ ...process.env, DEMO_MODE: "true", DATA_DIR: dataDir });
const app = await startApp({ config, transfers: world.transfers, rpc: solanaRpc(rpcUrl), environment: "fake" });
console.log(`FAKE MODE: API on http://${config.host}:${app.port}. No network, no SOL.`);

/** One scripted step, sent as JSON to POST /control. Answers with what the world saw so far. */
function control(step: Record<string, never>): unknown {
  const { action, id, address, lamports, patch, outcome, call, error, mode, height, delayMs } = step as Record<string, any>;
  if (action === "advance") world.advance(id, patch);
  if (action === "finish") world.finish(id, outcome);
  if (action === "payFromOutside") world.payFromOutside(address, lamports);
  if (action === "setBalance") world.setBalance(address, lamports);
  if (action === "failNext") world.failNext = { ...world.failNext, [call]: error };
  if (action === "rpcMode") world.rpcMode = mode;
  if (action === "height") world.height = height;
  if (action === "createDelay") world.createDelayMs = delayMs;
  return { calls: world.calls, sends: world.sends, height: world.height };
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.stop().then(() => process.exit(0)));
}
