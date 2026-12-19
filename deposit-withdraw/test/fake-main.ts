// `npm run start:fake`: the real server and page, with the scripted world of fakes.ts instead of
// Mainnet and the fake Privy of fakePrivy.ts instead of a Privy app. No network, no SOL, no
// account anywhere. It plays a demo by itself: new wallets hold 5 fake SOL; a few seconds after a
// deposit address is shown (the wallet's or a private one), an imaginary outside wallet pays it
// 2.5 SOL; the fake wallet approves its own payments; transfers finish by themselves in ~10 s.
//
// FAKE_CONTROL=1 (tests that drive a browser) turns that automation off and opens POST /control
// on the fake world's port, to script each step.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { solanaRpc } from "../server/solanaRpc.ts";
import { FakePrivy } from "./fakePrivy.ts";
import { FakeWorld } from "./fakes.ts";

const dataDir = process.env.DATA_DIR || "./data-fake";
const FAKE_WORLD_PORT = Number(process.env.FAKE_WORLD_PORT || 8899);
// The fake sign-in accepts any name: this server never listens anywhere but on this machine.
const LOOPBACK_HOST = "127.0.0.1";
mkdirSync(dataDir, { recursive: true });

const world = new FakeWorld(join(dataDir, "fake-world.json"));
const privy = new FakePrivy();
world.auto = process.env.FAKE_CONTROL !== "1";
/** The page's side of the demo: is it on, and "the user pays their wallet from outside" (fake mode only). */
const demo = {
  "/fake-privy/demo": () => ({ auto: world.auto }),
  "/fake-privy/demo-deposit": async ({ accessToken }: Record<string, unknown>) => {
    world.autoPayWallet(await privy.walletAddress(String(accessToken)));
    return {};
  },
};
const worldUrl = await world.listen(FAKE_WORLD_PORT, { ...privy.routes, ...demo, ...(!world.auto && { "/control": control }) });
const config = loadConfig({ ...process.env, DEMO_MODE: "true", DATA_DIR: dataDir, HOST: LOOPBACK_HOST });
const app = await startApp({
  config, transfers: world.transfers, rpc: solanaRpc(worldUrl), privy: privy.gateway, publicConfig: { environment: "fake", privyAppId: null },
});
console.log(`FAKE MODE: API on http://${config.host}:${app.port}. No network, no SOL, no Privy app.`);

/** One scripted step, sent as JSON to POST /control. Answers with what the world saw so far. */
function control(step: Record<string, never>): unknown {
  const { action, id, address, lamports, patch, outcome, call, error, mode, height, delayMs, name, missing } = step as Record<string, any>;
  if (action === "advance") world.advance(id, patch);
  if (action === "finish") world.finish(id, outcome);
  if (action === "payFromOutside") world.payFromOutside(address, lamports);
  if (action === "setBalance") world.setBalance(address, lamports);
  if (action === "failNext") world.failNext = { ...world.failNext, [call]: error };
  if (action === "rpcMode") world.rpcMode = mode;
  if (action === "height") world.height = height;
  if (action === "createDelay") world.createDelayMs = delayMs;
  if (action === "walletMissing") missing ? privy.withoutWallet.add(name) : privy.withoutWallet.delete(name);
  if (action === "privyDown") privy.down = Boolean(step["down"]);
  return { calls: world.calls, sends: world.sends, height: world.height, signatures: privy.signatures };
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.stop().then(() => process.exit(0)));
}
