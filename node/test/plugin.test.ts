/**
 * The release around the server: the Claude Code plugin, the .mcpb bundle,
 * the skills and the skills-only plugin. Each drifts silently when a tool is
 * renamed or a build is forgotten, so these tests pin them.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

import { beforeAll, describe, expect, it } from "vitest";

import { VERSION } from "../src/version.js";
import { connectServer } from "./helpers.js";

const nodeRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(nodeRoot, "..");
const SKILLS_PLUGIN = path.join(ROOT, "plugins", "ankiconnect-skills");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf-8");
const json = (rel: string) => JSON.parse(read(rel));

/** Every file under dir, keyed by its path relative to dir. */
function filesUnder(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath, e.name);
    out.set(path.relative(dir, full).split(path.sep).join("/"), readFileSync(full));
  }
  return out;
}

/** The entries of a zip archive (stored or deflated), read from its central directory. */
function unzip(file: string): Map<string, Buffer> {
  const buf = readFileSync(file);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const skip = nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const name = buf.toString("utf-8", at + 46, at + 46 + nameLen);
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    at += 46 + skip;
  }
  return out;
}

const skillFiles = [...filesUnder(path.join(ROOT, "skills"))]
  .filter(([rel]) => rel.endsWith(".md"))
  .map(([rel, bytes]) => [rel, bytes.toString("utf-8")] as const);
let tools: Set<string>;

beforeAll(async () => {
  const { client } = await connectServer();
  tools = new Set((await client.listTools()).tools.map((t) => t.name));
});

describe("skills", () => {
  it("call only registered tools", () => {
    const unknown = skillFiles.flatMap(([rel, text]) =>
      [...text.matchAll(/`([a-z][a-z_]+)\(/g)].map((m) => m[1]).filter((n) => !tools.has(n)).map((n) => `${rel}: ${n}`),
    );
    expect(unknown).toEqual([]);
  });

  it("card-writing backticks only tools and the parameters it explains", () => {
    const parameters = new Set(["today_only", "card_id"]);
    const text = read("skills/card-writing/SKILL.md");
    const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
    expect(named.filter((n) => !parameters.has(n) && !tools.has(n))).toEqual([]);
  });

  // Regression: in a chat fallback, Claude told the user "approve (keep as
  // is), reject (redesign it)", the reverse of the review page. Chat uses its
  // own words, each defined where it is asked for.
  it("redesign chat verdicts spell out what each word does", () => {
    const skill = read("skills/due-card-redesign/SKILL.md");
    for (const legend of [
      "`bad` = redesign it",
      "`ok` = keep it as it is",
      "`approve` = apply the proposal",
      "`rework` = redesign it again",
      "`keep_original` = leave the card as it is",
    ]) {
      expect(skill).toContain(legend);
    }
  });
});

describe("Claude Code plugin", () => {
  it(".mcp.json runs the committed node build", () => {
    const server = json(".mcp.json").mcpServers.ankiconnect;
    expect(server.command).toBe("node");
    expect(server.args).toEqual(["${CLAUDE_PLUGIN_ROOT}/node/dist/server.js"]);
    expect(existsSync(path.join(nodeRoot, "dist", "server.js"))).toBe(true);
  });

  // Regression: the Claude desktop app refuses to start a plugin server that
  // needs user settings (`user_config_unsupported`). The server finds the port
  // and defaults auto-launch on, so the plugin asks for nothing.
  it("declares no user settings", () => {
    expect(json(".claude-plugin/plugin.json")).not.toHaveProperty("userConfig");
    expect(read(".mcp.json")).not.toContain("user_config");
  });

  it("every manifest carries the server's version", () => {
    expect(json(".claude-plugin/plugin.json").version).toBe(VERSION);
    expect(json("node/package.json").version).toBe(VERSION);
    expect(json("mcpb/manifest.json").version).toBe(VERSION);
    expect(json("plugins/ankiconnect-skills/.claude-plugin/plugin.json").version).toBe(VERSION);
  });
});

describe("committed builds", () => {
  /** Mirror of sourceHash() in scripts/build.mjs. */
  function sourceHash(): string {
    const files = [...filesUnder(path.join(nodeRoot, "src")).keys()].map((rel) => `src/${rel}`);
    files.push("package-lock.json", "ui/card_review.html");
    const h = createHash("sha256");
    for (const rel of files.sort()) {
      h.update(rel + "\0");
      h.update(readFileSync(path.join(nodeRoot, rel)));
      h.update("\0");
    }
    return h.digest("hex");
  }

  // Regression guard: a stale node/dist ships old server code to every plugin
  // user. Rebuild with scripts/build_mcpb.sh after changing src/ or ui/.
  it("node/dist is fresh", () => {
    const stamped = readFileSync(path.join(nodeRoot, "dist", "source-hash.txt"), "utf-8").trim();
    expect(stamped, "node/dist is stale: run scripts/build_mcpb.sh").toBe(sourceHash());
  });

  it("the .mcpb holds the current build and manifest", () => {
    const bundle = unzip(path.join(ROOT, "bundle", "ankiconnect.mcpb"));
    for (const rel of ["server.js", "ui/card_review.html"]) {
      const committed = readFileSync(path.join(nodeRoot, "dist", rel));
      expect(bundle.get(`dist/${rel}`)?.equals(committed), `dist/${rel} is stale`).toBe(true);
    }
    expect(JSON.parse(bundle.get("manifest.json")!.toString("utf-8"))).toEqual(json("mcpb/manifest.json"));
  });
});

describe("skills-only plugin", () => {
  // The Claude app gets the server from the .mcpb, so this plugin ships a copy
  // of skills/ (a plugin installs from its own folder). Rebuild with
  // scripts/build_skills_plugin.sh.
  it("mirrors the root skills", () => {
    const root = filesUnder(path.join(ROOT, "skills"));
    const copy = filesUnder(path.join(SKILLS_PLUGIN, "skills"));
    expect([...copy.keys()].sort()).toEqual([...root.keys()].sort());
    for (const [rel, bytes] of root) expect(copy.get(rel)?.equals(bytes), rel).toBe(true);
  });

  it("has no server and is listed in the marketplace", () => {
    expect(json("plugins/ankiconnect-skills/.claude-plugin/plugin.json")).not.toHaveProperty("mcpServers");
    expect(existsSync(path.join(SKILLS_PLUGIN, ".mcp.json"))).toBe(false);
    const sources = Object.fromEntries(
      json(".claude-plugin/marketplace.json").plugins.map((p: { name: string; source: string }) => [p.name, p.source]),
    );
    expect(sources["ankiconnect-skills"]).toBe("./plugins/ankiconnect-skills");
  });
});
