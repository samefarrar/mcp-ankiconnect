/**
 * The tool wrapper (Python: handle_anki_connection_error / _run_tool) and
 * defineTool's FastMCP-compatible result shapes.
 */
import { describe, expect, it } from "vitest";
import * as z from "zod";

import { READ_ONLY } from "../src/annotations.js";
import { handleAnkiConnectionError, systemError } from "../src/errors.js";
import { AnkiConnectionError, AnkiLaunchError, ValueError } from "../src/exceptions.js";
import { defineTool, optional, toCallToolResult } from "../src/tool.js";
import { ankiError, connectServer, fakeAnki, refused } from "./helpers.js";

describe("SYSTEM_ERROR strings (same text as _run_tool)", () => {
  it("launch errors are shown verbatim", () => {
    expect(systemError("t", new AnkiLaunchError("Anki is closed."))).toBe("SYSTEM_ERROR: Anki is closed.");
  });

  it("connection errors ask the user to start Anki", () => {
    expect(systemError("t", new AnkiConnectionError("refused"))).toBe(
      "SYSTEM_ERROR: Cannot connect to Anki. Please inform the user that they need to start " +
        "their Anki application and ensure the AnkiConnect add-on is installed and enabled " +
        "before proceeding. Details: refused",
    );
  });

  it("ValueError is an error communicating with Anki", () => {
    expect(systemError("t", new ValueError("AnkiConnect error: x"))).toBe(
      "SYSTEM_ERROR: An error occurred communicating with Anki: AnkiConnect error: x. " +
        "Please inform the user about the error.",
    );
  });

  it("anything else names the tool", () => {
    expect(systemError("my_tool", new TypeError("bad"))).toBe(
      "SYSTEM_ERROR: An unexpected error occurred while executing the Anki tool 'my_tool'. Details: bad",
    );
  });

  it("the wrapper never throws", async () => {
    const tool = handleAnkiConnectionError("t", async (): Promise<string> => {
      throw new ValueError("nope");
    });
    expect(await tool()).toMatch(/^SYSTEM_ERROR: An error occurred communicating with Anki: nope\./);
  });
});

describe("defineTool through a real client", () => {
  const setup = (ctx: Parameters<typeof defineTool>[0]) => {
    defineTool(ctx, "decks", {
      description: "List decks.",
      annotations: READ_ONLY,
      inputSchema: { ids: optional(z.array(z.number().int())), limit: z.number().int().default(5) },
    }, async ({ ids, limit }) => {
      const decks = await ctx.anki().deckNames();
      return `${decks.join(",")} ids=${JSON.stringify(ids ?? null)} limit=${limit}`;
    });
    defineTool(ctx, "image", {
      description: "An image.",
      annotations: READ_ONLY,
      inputSchema: {},
      structuredOutput: false,
    }, async () => ({ type: "image", data: "QUJD", mimeType: "image/png" }));
  };

  it("string results carry structuredContent {result}, like FastMCP", async () => {
    const { call } = await connectServer(fakeAnki({ deckNames: ["A", "B"] }), { setup });
    expect(await call("decks", {})).toEqual({
      content: [{ type: "text", text: "A,B ids=null limit=5" }],
      structuredContent: { result: "A,B ids=null limit=5" },
    });
  });

  it("JSON-decodes a list sent as a string", async () => {
    const { text } = await connectServer(fakeAnki({ deckNames: [] }), { setup });
    expect(await text("decks", { ids: "[1, 2]" })).toBe(" ids=[1,2] limit=5");
  });

  it("an AnkiConnect error becomes a SYSTEM_ERROR result, not a thrown error", async () => {
    const anki = fakeAnki({ deckNames: () => { throw ankiError("collection is not available"); } });
    const { call } = await connectServer(anki, { setup });
    const result = await call("decks");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      result:
        "SYSTEM_ERROR: An error occurred communicating with Anki: AnkiConnect error: " +
        "collection is not available. Please inform the user about the error.",
    });
  });

  it("a refused connection without a launcher asks the user to start Anki", async () => {
    const anki = fakeAnki({ deckNames: () => { throw refused(); } });
    const { text } = await connectServer(anki, { setup });
    expect(await text("decks")).toMatch(/^SYSTEM_ERROR: Cannot connect to Anki\./);
    expect(anki.calls).toHaveLength(3);
  });

  it("image results become an image block with no outputSchema", async () => {
    const { call, client } = await connectServer(fakeAnki(), { setup });
    expect(await call("image")).toEqual({
      content: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
    });
    const tool = (await client.listTools()).tools.find((t) => t.name === "image");
    expect(tool?.outputSchema).toBeUndefined();
  });

  it("dict results are pretty JSON text", () => {
    expect(toCallToolResult({ a: "é" }, false)).toEqual({
      content: [{ type: "text", text: '{\n  "a": "é"\n}' }],
    });
  });
});
