// Cloudflare Workers refuse to compile WebAssembly from bytes at run time
// ("Wasm code generation disallowed by embedder"); only a module compiled at upload time, imported
// from a .wasm file, can be instantiated. createTransfer loads the SDK's FROST wasm from inlined
// bytes, so this module hands the runtime the same wasm, compiled at upload time, instead.
//
// scripts/extract-frost-wasm.mjs copies the bytes from the installed SDK before each build. Only an
// instantiate call with exactly those bytes (same length and SHA-256) is redirected; any other
// call is untouched. Import this module before the SDK runs (see index.ts).
import frostModule from "./generated/frost_bg.wasm";
import frostInfo from "./generated/frost_bg.json";

const instantiate = WebAssembly.instantiate.bind(WebAssembly);

function asBytes(source: unknown): Uint8Array | null {
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  return null;
}

async function isFrostWasm(bytes: Uint8Array): Promise<boolean> {
  if (bytes.byteLength !== frostInfo.byteLength) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex === frostInfo.sha256;
}

WebAssembly.instantiate = (async (source: BufferSource | WebAssembly.Module, imports?: WebAssembly.Imports) => {
  const bytes = asBytes(source);
  if (bytes !== null && (await isFrostWasm(bytes))) return instantiate(frostModule, imports);
  return instantiate(source as BufferSource, imports);
}) as typeof WebAssembly.instantiate;
