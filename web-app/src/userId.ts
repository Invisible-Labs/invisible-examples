// One random ID per browser profile, created once and never changed. The page passes it as
// `userId` on every transfer, so the coordinator never pays a transfer with SOL from a deposit of
// the same browser user (wallet A -> deposit -> wallet B would link two wallets of one person).
// Not per wallet: one person often connects several wallets. Keep the key on sign-out and when the
// app clears its other data. No secret in the browser: the value is random, so its hash cannot be
// guessed. Another browser or device gets another ID.
const USER_ID_STORAGE_KEY = "invisible-example-web-app:invisible-user-id";
const USER_ID_LOCK_NAME = "invisible-example-web-app:invisible-user-id";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const NO_BROWSER_USER_ID_MESSAGE =
  "This browser cannot keep one transfer ID across tabs. Use an up-to-date browser over HTTPS.";

/** Returns the stored ID, or creates it under a Web Lock so two tabs never create two IDs. */
export async function getBrowserUserId(): Promise<string> {
  // Fail closed: no ID, no transfer.
  if (!globalThis.isSecureContext || !("locks" in navigator)) throw new Error(NO_BROWSER_USER_ID_MESSAGE);
  return navigator.locks.request(USER_ID_LOCK_NAME, () => {
    const stored = localStorage.getItem(USER_ID_STORAGE_KEY);
    if (stored !== null && UUID_PATTERN.test(stored)) return stored;
    const fresh = crypto.randomUUID();
    localStorage.setItem(USER_ID_STORAGE_KEY, fresh);
    return fresh;
  });
}
