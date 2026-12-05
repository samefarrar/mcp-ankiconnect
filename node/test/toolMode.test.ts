/** Port of the ANKI_TOOLS tests in tests/test_remote_mode.py. */
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { DESTRUCTIVE, EDIT, NETWORK, READ_ONLY } from "../src/annotations.js";
import { createServer } from "../src/server.js";
import { defineTool } from "../src/tool.js";
import { applyToolMode, ASK_TIER } from "../src/toolMode.js";
import spec from "./fixtures/python-spec.json" with { type: "json" };
import { NO_LAUNCH } from "./helpers.js";

/** A server with a few stand-in tools carrying the real tools' annotations. */
function serverWithTools() {
  const { ctx } = createServer({ launcher: NO_LAUNCH, toolMode: "all" });
  const tools = {
    search_notes: READ_ONLY,
    sync: NETWORK,
    update_note_tags: EDIT,
    delete_notes: DESTRUCTIVE,
  };
  for (const [name, annotations] of Object.entries(tools)) {
    if (!ctx.tools.has(name)) {
      defineTool(ctx, name, { description: name, annotations, inputSchema: { x: z.number().optional() } }, async () => "");
    }
  }
  return ctx;
}

describe("applyToolMode", () => {
  it("ASK_TIER names real tools and matches main.py", () => {
    const names = new Set(spec.tools.map((t) => t.name));
    for (const name of ASK_TIER) expect(names.has(name)).toBe(true);
    expect([...ASK_TIER].sort()).toEqual(spec.ask_tier);
  });

  it("read keeps read-only tools and sync", () => {
    const ctx = serverWithTools();
    applyToolMode(ctx, "read");
    expect([...ctx.tools.keys()].sort()).toEqual(
      [...ctx.tools.values()]
        .filter((t) => t.annotations.readOnlyHint === true || t.name === "sync")
        .map((t) => t.name)
        .sort(),
    );
    expect(ctx.tools.has("sync")).toBe(true);
    expect(ctx.tools.has("search_notes")).toBe(true);
    expect(ctx.tools.has("update_note_tags")).toBe(false);
  });

  it("safe drops only the ask tier", () => {
    const ctx = serverWithTools();
    const before = ctx.tools.size;
    applyToolMode(ctx, "safe");
    expect(ctx.tools.has("delete_notes")).toBe(false);
    expect(ctx.tools.size).toBe(before - 1);
  });

  it("reads ANKI_TOOLS when no mode is given", () => {
    vi.stubEnv("ANKI_TOOLS", "safe");
    const ctx = serverWithTools();
    applyToolMode(ctx);
    expect(ctx.tools.has("delete_notes")).toBe(false);
  });

  it("an unknown mode fails loudly", () => {
    expect(() => applyToolMode(serverWithTools(), "everything")).toThrow(
      "ANKI_TOOLS must be all, safe or read, not 'everything'",
    );
  });
});
