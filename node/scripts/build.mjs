// Bundle src/index.ts into one dist/server.js that needs no node_modules,
// so the .mcpb Desktop Extension can ship it alone, and copy the review page.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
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
console.log("built dist/server.js and dist/ui/card_review.html");
