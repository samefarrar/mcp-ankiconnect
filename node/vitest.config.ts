import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // esbuild embeds this .wasm as bytes (loader "binary"); do the same here.
      "@jsquash/webp/codec/dec/webp_dec.wasm": fileURLToPath(
        new URL("./test/support/webpWasm.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // Every test gets a clean env: tools read process.env at call time.
    unstubEnvs: true,
    restoreMocks: true,
  },
});
