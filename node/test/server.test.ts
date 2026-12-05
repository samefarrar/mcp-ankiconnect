/** Server-level parity: instructions, the search-syntax resource, versions, presets. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ADDITIVE, DESTRUCTIVE, EDIT, NETWORK, READ_ONLY } from "../src/annotations.js";
import { SEARCH_SYNTAX_GUIDE, SERVER_INSTRUCTIONS } from "../src/prompts.js";
import { SERVER_NAME } from "../src/server.js";
import { VERSION } from "../src/version.js";
import spec from "./fixtures/python-spec.json" with { type: "json" };
import { connectServer } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRoot = path.join(here, "..");
const repoRoot = path.join(nodeRoot, "..");

describe("server", () => {
  it("announces the Python server's name and instructions", async () => {
    const { client } = await connectServer();
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(SERVER_NAME).toBe("mcp-ankiconnect");
    expect(client.getInstructions()).toBe(spec.instructions);
    expect(SERVER_INSTRUCTIONS).toBe(spec.instructions);
  });

  it("serves anki://docs/search-syntax like the Python resource", async () => {
    const { client } = await connectServer();
    const listed = (await client.listResources()).resources.find(
      (r) => r.uri === "anki://docs/search-syntax",
    );
    const expected = spec.resources.find((r) => r.uri === "anki://docs/search-syntax");
    expect(listed).toEqual(expected);
    const read = await client.readResource({ uri: "anki://docs/search-syntax" });
    expect(read.contents).toEqual([
      { uri: "anki://docs/search-syntax", mimeType: "text/markdown", text: SEARCH_SYNTAX_GUIDE },
    ]);
  });

  it("lists no prompts, as FastMCP does, instead of method-not-found", async () => {
    const { client } = await connectServer();
    expect(client.getServerCapabilities()?.prompts).toBeDefined();
    expect((await client.listPrompts()).prompts).toEqual([]);
  });

  it("advertises default null on optional parameters, as FastMCP does", async () => {
    const { client } = await connectServer();
    const tool = (await client.listTools()).tools.find((t) => t.name === "num_cards_due_today");
    const deck = (tool?.inputSchema.properties as Record<string, { default?: unknown }>).deck;
    expect(deck.default).toBeNull();
    expect(tool?.inputSchema.required ?? []).not.toContain("deck");
  });

  it("version equals package.json and pyproject.toml", () => {
    const pkg = JSON.parse(readFileSync(path.join(nodeRoot, "package.json"), "utf-8"));
    const pyproject = readFileSync(path.join(repoRoot, "pyproject.toml"), "utf-8");
    const pyVersion = /^version\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1];
    expect(pkg.version).toBe(VERSION);
    expect(pyVersion).toBe(VERSION);
  });

  it("annotation presets equal server.py's", () => {
    const of = (name: string) => spec.tools.find((t) => t.name === name)?.annotations;
    expect(READ_ONLY).toEqual(of("search_notes"));
    expect(ADDITIVE).toEqual(of("add_notes"));
    expect(EDIT).toEqual(of("update_note_tags"));
    expect(DESTRUCTIVE).toEqual(of("delete_notes"));
    expect(NETWORK).toEqual(of("sync"));
  });
});
