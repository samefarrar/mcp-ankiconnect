/** Server-level surface: name, instructions, the search-syntax resource, version, presets. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ADDITIVE, DESTRUCTIVE, EDIT, NETWORK, READ_ONLY } from "../src/annotations.js";
import { SEARCH_SYNTAX_GUIDE, SERVER_INSTRUCTIONS } from "../src/prompts.js";
import { SERVER_NAME } from "../src/server.js";
import { VERSION } from "../src/version.js";
import { connectServer } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeRoot = path.join(here, "..");

describe("server", () => {
  it("announces its name and instructions", async () => {
    const { client } = await connectServer();
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(SERVER_NAME).toBe("mcp-ankiconnect");
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  });

  it("serves anki://docs/search-syntax", async () => {
    const { client } = await connectServer();
    const listed = (await client.listResources()).resources.find(
      (r) => r.uri === "anki://docs/search-syntax",
    );
    expect(listed).toMatchObject({ uri: "anki://docs/search-syntax", mimeType: "text/markdown" });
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

  it("version equals package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(nodeRoot, "package.json"), "utf-8"));
    expect(pkg.version).toBe(VERSION);
  });

  it("tools carry their annotation presets", async () => {
    const { client } = await connectServer();
    const tools = (await client.listTools()).tools;
    const of = (name: string) => tools.find((t) => t.name === name)?.annotations;
    expect(of("search_notes")).toMatchObject(READ_ONLY);
    expect(of("add_notes")).toMatchObject(ADDITIVE);
    expect(of("update_note_tags")).toMatchObject(EDIT);
    expect(of("delete_notes")).toMatchObject(DESTRUCTIVE);
    expect(of("sync")).toMatchObject(NETWORK);
  });
});
