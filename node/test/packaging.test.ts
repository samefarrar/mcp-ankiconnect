/**
 * The node .mcpb manifest: same identity and metadata as the Python bundle's
 * (mcpb/manifest.json at the repo root), server type node, version in step.
 * Mirrors the manifest checks in tests/test_plugin_packaging.py.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { VERSION } from "../src/version.js";

const nodeRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => JSON.parse(readFileSync(p, "utf-8"));
const nodeManifest = read(path.join(nodeRoot, "mcpb", "manifest.json"));
const pyManifest = read(path.join(nodeRoot, "..", "mcpb", "manifest.json"));

describe("node .mcpb manifest", () => {
  it("launches dist/server.js with the app's own node", () => {
    expect(nodeManifest.manifest_version).toBe("0.3");
    expect(nodeManifest.server).toEqual({
      type: "node",
      entry_point: "dist/server.js",
      mcp_config: { command: "node", args: ["${__dirname}/dist/server.js"] },
    });
    expect(nodeManifest.compatibility.runtimes).toEqual({ node: ">=18" });
  });

  it("keeps the server version", () => {
    expect(nodeManifest.version).toBe(VERSION);
  });

  it("shares every other field with the Python bundle's manifest", () => {
    const strip = ({ server: _s, compatibility, ...rest }: Record<string, any>) => ({
      ...rest,
      platforms: compatibility.platforms,
    });
    expect(strip(nodeManifest)).toEqual(strip(pyManifest));
  });
});
