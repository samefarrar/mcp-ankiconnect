// Bundle scripts/ioDemo.ts (TypeScript, imports src/) and run it.
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(mkdtempSync(join(tmpdir(), "io-demo-")), "ioDemo.mjs");
await build({
  entryPoints: [join(here, "ioDemo.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20", // else esbuild embeds the wasm with Uint8Array.fromBase64
  loader: { ".wasm": "binary" },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  define: { "import.meta.dirname": JSON.stringify(here) },
});
await import(pathToFileURL(outfile).href);
