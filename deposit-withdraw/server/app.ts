// Wires the server. The real start (main.ts) and the fake one (test/fake-main.ts) differ only by
// what they pass as `transfers`, `rpc` and `privy`.
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Accounts } from "./accounts.ts";
import type { Config } from "./config.ts";
import type { PublicConfig } from "../shared/api.ts";
import { createHttpServer } from "./http.ts";
import { Operations, type Timings } from "./operations.ts";
import type { PrivateTransfers } from "./privateTransfers.ts";
import type { PrivyGateway } from "./privy.ts";
import type { SolanaRpc } from "./solanaRpc.ts";
import { Store } from "./store.ts";

const APP_DATA_FILE = "app.json";

export type AppParts = {
  config: Config;
  transfers: PrivateTransfers;
  rpc: SolanaRpc;
  privy: PrivyGateway;
  /** Real: Mainnet and the Privy App ID. Fake: no App ID, the page uses the fake sign-in of test/. */
  publicConfig: Pick<PublicConfig, "environment" | "privyAppId">;
  timings?: Partial<Timings>;
};

export async function startApp({ config, transfers, rpc, privy, publicConfig, timings }: AppParts): Promise<{ port: number; stop: () => Promise<void> }> {
  const store = new Store(join(config.dataDir, APP_DATA_FILE));
  const operations = new Operations({ store, transfers, rpc, timings });
  const server = createHttpServer(new Accounts(store, privy), operations, config.webOrigins, { ...publicConfig, walletRpcUrl: config.walletRpcUrl });
  await operations.resume(); // every transfer and payment that was open when the server stopped
  await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      operations.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await transfers.close();
    },
  };
}
