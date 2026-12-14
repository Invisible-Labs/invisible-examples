// The only file that talks to the Invisible SDK. The rest of the server uses this small interface,
// so tests replace it with a scripted fake (test/fakes.ts) and never touch Mainnet.
import { fileStorage } from "@invisible-labs/sdk/node";
import {
  close,
  connect,
  createTransfer,
  listTransfers,
  refundTransfer,
  waitForTransfer,
  type CreateTransferInput,
  type RefundAccepted,
  type Transfer,
  type TransferRecord,
  type TransferResult,
  type TransferUpdate,
} from "@invisible-labs/sdk/transfer";
import { join } from "node:path";
import { APP_NAMESPACE, NETWORK, type Config } from "./config.ts";

export interface PrivateTransfers {
  /** `userId` is required here although the SDK leaves it optional: a missing one must not compile. */
  create(input: CreateTransferInput & { userId: string }): Promise<Transfer>;
  wait(transferId: string, onUpdate: (update: TransferUpdate) => void): Promise<TransferResult>;
  refund(transferId: string): Promise<RefundAccepted>;
  refundByCode(recoveryCode: string): Promise<RefundAccepted>;
  /** Transfers the SDK storage still follows: used once at startup. */
  listActive(): Promise<readonly TransferRecord[]>;
  close(): Promise<void>;
}

export async function connectInvisible(config: Config): Promise<PrivateTransfers> {
  const client = await connect({
    network: NETWORK,
    // Encrypted records (status secret, Recovery Code) that survive a restart.
    storage: fileStorage(join(config.dataDir, "transfers"), { encryptionKey: config.storageKey }),
    // Each account id is hashed locally, keyed with USER_ID_SECRET: a user's own deposits never
    // pay that same user. Changing either value would start new ids.
    appNamespace: APP_NAMESPACE,
    userIdSecret: config.userIdSecret,
    ...(config.coordinatorUrl !== undefined && { coordinatorUrl: config.coordinatorUrl }),
  });
  if (!client.durableStorage) throw new Error("Transfer records would be lost on restart: check DATA_DIR");
  return {
    create: (input) => createTransfer(client, input),
    wait: (transferId, onUpdate) => waitForTransfer(client, transferId, { onUpdate }),
    refund: (transferId) => refundTransfer(client, transferId),
    refundByCode: (recoveryCode) => refundTransfer(client, { recoveryCode }),
    listActive: () => listTransfers(client, { active: true }),
    close: () => close(client),
  };
}
