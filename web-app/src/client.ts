// One SDK client for the page, created outside render. Persistence is off by default; it is turned
// on here so a reload resumes open transfers. No socket opens before the first transfer call.
import { connect, type ConnectionStatus } from "@invisible-labs/sdk/transfer";
import { useSyncExternalStore } from "react";

/** Names this app in the hash of the browser user ID. Never change it: earlier deposits would no longer be excluded. */
const APP_NAMESPACE = "web-app.invisible-examples";

let connection: ConnectionStatus = "idle";
const listeners = new Set<() => void>();

export const clientPromise = connect({
  network: "mainnet",
  appNamespace: APP_NAMESPACE,
  clientPersistence: true,
  onConnectionChange: (status) => {
    connection = status;
    for (const listener of listeners) listener();
  },
});

/**
 * Health of the SDK connection. The SDK attests the coordinator on every (re)connection and never
 * uses an unattested channel, so "open" means "attested".
 */
export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => connection,
  );
}
