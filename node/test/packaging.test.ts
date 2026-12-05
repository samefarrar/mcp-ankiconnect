/**
 * The .mcpb manifest (mcpb/manifest.json at the repo root) launches this
 * package's bundle with the Claude app's own Node, and keeps its version.
 * The bundle's freshness is checked in tests/test_plugin_packaging.py.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { VERSION } from "../src/version.js";

const nodeRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => JSON.parse(readFileSync(p, "utf-8"));
const manifest = read(path.join(nodeRoot, "..", "mcpb", "manifest.json"));
const pkg = read(path.join(nodeRoot, "package.json"));

describe(".mcpb manifest", () => {
  it("launches dist/server.js with the app's own node", () => {
    expect(manifest.manifest_version).toBe("0.3");
    expect(manifest.server).toEqual({
      type: "node",
      entry_point: "dist/server.js",
      mcp_config: { command: "node", args: ["${__dirname}/dist/server.js"] },
    });
    expect(manifest.compatibility.runtimes).toEqual({ node: ">=18" });
  });

  it("keeps the server version", () => {
    expect(manifest.version).toBe(VERSION);
    expect(pkg.version).toBe(VERSION);
  });
});
