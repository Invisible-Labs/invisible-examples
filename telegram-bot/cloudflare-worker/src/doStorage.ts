// SDK StorageAdapter on Durable Object storage, encrypted with AES-256-GCM (WebCrypto).
//
// - One storage entry per (namespace, key). Value = IV (12 bytes) || ciphertext+tag.
//   (namespace, key) is the associated data, so a value copied to another slot fails to decrypt.
// - A fresh random IV per write. The 32-byte key comes from the STORAGE_KEY secret, never stored.
// - A sealed key-check entry is written on first use: a wrong key throws instead of reading
//   records as missing.
// - Durable Object storage is strongly consistent and one object runs one request at a time per
//   storage operation, so the SDK sees its own writes (KV is eventually consistent: not used).
// - Entry names hold the namespace and the SDK key (a transfer id). Transfer ids alone do not
//   allow to read a transfer: its status secret and Recovery Code are inside the encrypted value.
import type { StorageAdapter } from "@invisible-labs/sdk/storage";

export const STORAGE_KEY_BYTES = 32;
const IV_BYTES = 12;
const ENTRY_PREFIX = "sdk:";
const SEPARATOR = "\u0000";
const KEY_CHECK_ENTRY = "storage-key-check";
const KEY_CHECK_PLAINTEXT = new TextEncoder().encode("invisible-examples:do-storage:key-check:v1");
const ALGORITHM = "AES-GCM";

class StorageDecryptError extends Error {
  constructor() {
    super("stored record cannot be decrypted: wrong STORAGE_KEY or corrupted entry");
    this.name = "StorageDecryptError";
  }
}

const entryName = (namespace: string, key: string) => `${ENTRY_PREFIX}${namespace}${SEPARATOR}${key}`;
const namespacePrefix = (namespace: string) => `${ENTRY_PREFIX}${namespace}${SEPARATOR}`;
const associatedData = (name: string) => new TextEncoder().encode(name);

async function seal(key: CryptoKey, name: string, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: ALGORITHM, iv, additionalData: associatedData(name) }, key, plaintext);
  const out = new Uint8Array(IV_BYTES + sealed.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(sealed), IV_BYTES);
  return out;
}

async function open(key: CryptoKey, name: string, stored: Uint8Array): Promise<Uint8Array> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: ALGORITHM, iv: stored.subarray(0, IV_BYTES), additionalData: associatedData(name) },
      key,
      stored.subarray(IV_BYTES),
    );
    return new Uint8Array(plain);
  } catch {
    throw new StorageDecryptError();
  }
}

/** Encrypted StorageAdapter on `storage` (a Durable Object's `ctx.storage`). */
export async function durableObjectStorage(storage: DurableObjectStorage, rawKey: Uint8Array): Promise<StorageAdapter> {
  if (rawKey.byteLength !== STORAGE_KEY_BYTES) throw new TypeError(`STORAGE_KEY must be ${STORAGE_KEY_BYTES} bytes`);
  const key = await crypto.subtle.importKey("raw", rawKey, ALGORITHM, false, ["encrypt", "decrypt"]);

  const check = await storage.get<Uint8Array>(KEY_CHECK_ENTRY);
  if (check === undefined) {
    await storage.put(KEY_CHECK_ENTRY, await seal(key, KEY_CHECK_ENTRY, KEY_CHECK_PLAINTEXT));
  } else {
    await open(key, KEY_CHECK_ENTRY, check);
  }

  return {
    kind: "server-custom",
    async put(namespace, entryKey, value) {
      const name = entryName(namespace, entryKey);
      await storage.put(name, await seal(key, name, value));
    },
    async get(namespace, entryKey) {
      const name = entryName(namespace, entryKey);
      const stored = await storage.get<Uint8Array>(name);
      return stored === undefined ? null : open(key, name, stored);
    },
    async list(namespace) {
      const prefix = namespacePrefix(namespace);
      const entries = await storage.list({ prefix });
      return [...entries.keys()].map((name) => name.slice(prefix.length));
    },
    async remove(namespace, entryKey) {
      await storage.delete(entryName(namespace, entryKey));
    },
  };
}
