/**
 * WebP decoding through @jsquash/webp (libwebp compiled to wasm). The wasm
 * bytes are embedded in dist/server.js by esbuild's binary loader (and by a
 * matching plugin in vitest.config.ts), so nothing is fetched or installed.
 */
import { init } from "@jsquash/webp/decode.js";
import decode from "@jsquash/webp/decode.js";
import wasmBytes from "@jsquash/webp/codec/dec/webp_dec.wasm";

import type { Raster } from "./image.js";

/** The WebAssembly global; tsconfig's lib (no DOM) does not declare it. */
const wasm = (globalThis as unknown as {
  WebAssembly: { compile(bytes: Uint8Array): Promise<unknown> };
}).WebAssembly;

let ready: Promise<void> | null = null;

/** Compile the decoder once, on first use: most calls never need it. */
function initDecoder(): Promise<void> {
  if (ready === null) {
    // init's typings omit the compiled-module overload it accepts.
    ready = wasm.compile(wasmBytes).then((module) => init(module as never));
  }
  return ready;
}

export async function decodeWebp(bytes: Uint8Array): Promise<Raster> {
  await initDecoder();
  const copy = bytes.slice().buffer as ArrayBuffer;
  const img = await decode(copy);
  return { width: img.width, height: img.height, data: new Uint8Array(img.data.buffer) };
}
