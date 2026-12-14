// Starts the real server: Solana Mainnet, real SOL.
import { startApp } from "./app.ts";
import { ConfigError, loadConfig, loadPrivySettings, NETWORK, type Config } from "./config.ts";
import { connectInvisible } from "./privateTransfers.ts";
import { connectPrivy, type PrivySettings } from "./privy.ts";
import { solanaRpc, warnIfRpcUnusable } from "./solanaRpc.ts";

let config: Config;
let privySettings: PrivySettings;
try {
  privySettings = loadPrivySettings();
  config = loadConfig();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(`Configuration error: ${error.message}`);
  process.exit(1);
}

const rpc = solanaRpc(config.rpcUrl);
const app = await startApp({
  config,
  transfers: await connectInvisible(config),
  rpc,
  privy: connectPrivy(privySettings),
  publicConfig: { environment: NETWORK, privyAppId: privySettings.appId },
});
console.log(`API on http://${config.host}:${app.port} (Solana ${NETWORK}, real SOL)`);
void warnIfRpcUnusable(rpc);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.stop().then(() => process.exit(0)));
}
