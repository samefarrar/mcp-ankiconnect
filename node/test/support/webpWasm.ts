/**
 * Stands in for the .wasm import under vitest (see vitest.config.ts): the
 * built server gets the same bytes from esbuild's binary loader.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const bytes = new Uint8Array(readFileSync(require.resolve("@jsquash/webp/codec/dec/webp_dec.wasm")));
export default bytes;
