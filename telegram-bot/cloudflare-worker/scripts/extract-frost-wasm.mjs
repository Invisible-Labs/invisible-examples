// Cloudflare Workers refuse WebAssembly.instantiate(bytes): only modules compiled at upload time
// (a .wasm import) may run. The SDK inlines its FROST wasm as base64, so this script copies those
// exact bytes out of the INSTALLED SDK into src/generated/, where wrangler bundles them as a
// compiled module (see src/frostWasm.ts). Runs before every `wrangler dev` and `wrangler deploy`
// (wrangler.jsonc "build"), so the wasm always matches the installed SDK version.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SDK_DIST = join(ROOT, "node_modules/@invisible-labs/sdk/dist");
const OUT_DIR = join(ROOT, "src/generated");
const INLINED = /var frost_bg_default = __toBinary\("([A-Za-z0-9+/=]+)"\)/;
const WASM_MAGIC = "0061736d";

const matches = readdirSync(SDK_DIST)
  .filter((name) => name.endsWith(".js"))
  .map((name) => INLINED.exec(readFileSync(join(SDK_DIST, name), "utf8")))
  .filter((match) => match !== null);
if (matches.length !== 1) {
  throw new Error(`expected one inlined FROST wasm in ${SDK_DIST}, found ${matches.length}`);
}
const bytes = Buffer.from(matches[0][1], "base64");
if (bytes.subarray(0, 4).toString("hex") !== WASM_MAGIC) throw new Error("inlined FROST payload is not wasm");
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "frost_bg.wasm"), bytes);
const sha256 = createHash("sha256").update(bytes).digest("hex");
writeFileSync(join(OUT_DIR, "frost_bg.json"), JSON.stringify({ byteLength: bytes.byteLength, sha256 }) + "\n");
console.log(`FROST wasm extracted from the installed SDK: ${bytes.byteLength} bytes, sha256 ${sha256}`);
