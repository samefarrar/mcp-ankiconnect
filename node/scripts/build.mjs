// Bundle src/index.ts into one dist/server.js that needs no node_modules,
// so the .mcpb Desktop Extension can ship it alone, and copy the review page.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
mkdirSync(join(dist, "ui"), { recursive: true });

await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile: join(dist, "server.js"),
  bundle: true,
  platform: "node",
  target: "node18", // the .mcpb manifest declares node >=18
  format: "esm",
  sourcemap: false,
  legalComments: "none",
  // The WebP decoder's wasm is embedded as bytes (see src/webp.ts).
  loader: { ".wasm": "binary" },
  // ESM bundles of CJS deps (express etc.) call require(); give them one.
  banner: {
    js: [
      "#!/usr/bin/env node",
      "import { createRequire as __mcpCreateRequire } from 'node:module';",
      "const require = __mcpCreateRequire(import.meta.url);",
    ].join("\n"),
  },
});

// The MCP Apps page is served from disk beside the bundle (see src/tools/app.ts).
copyFileSync(
  join(root, "..", "mcp_ankiconnect", "ui", "card_review.html"),
  join(dist, "ui", "card_review.html"),
);
// dist/ is committed, because the Claude Code plugin runs it straight from the
// repo. Stamp a hash of every input so tests/test_plugin_packaging.py can
// tell a stale build from a fresh one without running esbuild.
writeFileSync(join(dist, "source-hash.txt"), sourceHash() + "\n");
console.log("built dist/server.js, dist/ui/card_review.html and dist/source-hash.txt");

/** sha256 over (path, bytes) of src/**, package-lock.json and the review
 * page, in sorted path order. Mirrored in tests/test_plugin_packaging.py. */
function sourceHash() {
  const files = readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath ?? e.path, e.name).slice(root.length + 1).split("\\").join("/"));
  files.push("package-lock.json", "../mcp_ankiconnect/ui/card_review.html");
  const h = createHash("sha256");
  for (const rel of files.sort()) {
    h.update(rel + "\0");
    h.update(readFileSync(join(root, rel)));
    h.update("\0");
  }
  return h.digest("hex");
}
