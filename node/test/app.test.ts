/** Port of tests/test_app_tools.py. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { APP_MIME_TYPE, CARD_REVIEW_URI, hostPageSupport, logUiEvent } from "../src/tools/app.js";
import { connectServer, fakeAnki, type Connected } from "./helpers.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const UI_CAPS = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [APP_MIME_TYPE] } },
};

let dir: string;
let decisions: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "anki-app-"));
  decisions = path.join(dir, "decisions.jsonl");
  vi.stubEnv("ANKI_DECISIONS_FILE", decisions);
});

const events = () =>
  readFileSync(path.join(dir, "ui-events.jsonl"), "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

function notes(...pairs: [number, string][]) {
  return pairs.map(([noteId, front]) => ({
    noteId,
    modelName: "Basic",
    tags: [],
    fields: { Front: { value: front }, Back: { value: "" } },
  }));
}

function server(rows: unknown[] = [], opts: Parameters<typeof connectServer>[1] = {}) {
  return connectServer(fakeAnki({ notesInfo: rows }), opts);
}

const asHost = { clientCapabilities: UI_CAPS as never, clientName: "claude-desktop" };

async function tools(c: Connected) {
  return Object.fromEntries((await c.client.listTools()).tools.map((t) => [t.name, t]));
}

const textOf = (r: { content: any[] }) => r.content[0].text as string;

describe("linking the tool to its page", () => {
  it("links the page", async () => {
    const t = (await tools(await server()))["open_card_review"];
    const ui = (t._meta as any).ui;
    expect(ui.resourceUri).toBe(CARD_REVIEW_URI);
    expect(ui.visibility).toContain("model");
  });
  it("also sends the deprecated link key", async () => {
    const t = (await tools(await server()))["open_card_review"];
    expect((t._meta as any)["ui/resourceUri"]).toBe(CARD_REVIEW_URI);
  });
  it("makes record_card_decisions app-only", async () => {
    const t = (await tools(await server()))["record_card_decisions"];
    expect((t._meta as any).ui.visibility).toEqual(["app"]);
  });
  it("registers the page as MCP App html and logs the fetch", async () => {
    const c = await server();
    const listed = (await c.client.listResources()).resources.find((r) => r.uri === CARD_REVIEW_URI);
    expect(listed?.mimeType).toBe(APP_MIME_TYPE);
    const read = await c.client.readResource({ uri: CARD_REVIEW_URI });
    expect((read.contents[0] as { text: string }).text).toContain("ui/initialize");
    expect(events().at(-1).event).toBe("page_fetched");
  });
  it("declares its font origins and border", async () => {
    const c = await server();
    const r = (await c.client.listResources()).resources.find((x) => x.uri === CARD_REVIEW_URI);
    const ui = (r?._meta as any).ui;
    expect(new Set(ui.csp.resourceDomains)).toEqual(
      new Set(["https://fonts.googleapis.com", "https://fonts.gstatic.com"]),
    );
    expect(ui.prefersBorder).toBe(false);
  });
  it("carries the same _meta on the read contents, as FastMCP does", async () => {
    // Regression: hosts read csp/prefersBorder from the contents item, and the
    // port listed the _meta but served the page without it.
    const c = await server();
    const listed = (await c.client.listResources()).resources.find(
      (x) => x.uri === CARD_REVIEW_URI,
    );
    const read = await c.client.readResource({ uri: CARD_REVIEW_URI });
    expect(read.contents[0]._meta).toEqual(listed?._meta);
  });
});

describe("open_card_review results", () => {
  it("gives the page clean notes in order", async () => {
    const c = await server(notes([2, "<b>Q2</b>"], [1, "Q1"]));
    const r = await c.call("open_card_review", { note_ids: [1, 2], context: { "2": "leaks c1" } });
    const data = r.structuredContent as any;
    expect(data.notes.map((n: any) => n.noteId)).toEqual([1, 2]);
    expect(data.notes[0].fields).toEqual({ Front: "Q1" });
    expect(data.notes[1].fields.Front).toBe("<b>Q2</b>");
    expect(data.notes[1].context).toBe("leaks c1");
    expect(data.missing).toEqual([]);
  });

  it("gives the model a one-line summary when a page is shown", async () => {
    const c = await server(notes([1, "Q1"], [2, "Q2"]), asHost);
    const r = await c.call("open_card_review", { note_ids: [1, 2, 3] });
    const text = textOf(r);
    expect(text).toContain("2 notes");
    expect(text).toContain("1 not found");
    expect(text).toContain("submit");
    expect(text).not.toContain("Q1");
    expect((r.structuredContent as any).page_supported).toBe(true);
  });

  it("gives the model the notes when support was not announced", async () => {
    // Regression: unannounced hosts only *may* lack the page.
    const c = await server(notes([1, "Q1"]));
    const r = await c.call("open_card_review", { note_ids: [1] });
    const text = textOf(r);
    expect(text).toContain("may not appear");
    expect(text.toLowerCase()).toContain("ask");
    expect(text).toContain("Q1");
    expect((r.structuredContent as any).page_supported).toBe(false);
  });

  it("reports missing notes", async () => {
    const c = await server([{}]);
    const data = (await c.call("open_card_review", { note_ids: [99] })).structuredContent as any;
    expect(data.notes).toEqual([]);
    expect(data.missing).toEqual([99]);
  });

  it.each([[[]], [Array.from({ length: 51 }, (_, i) => i)]])(
    "flags bad input as a SYSTEM_ERROR (%#)",
    async (note_ids) => {
      const r = await (await server()).call("open_card_review", { note_ids });
      expect(r.isError).toBe(true);
      expect(textOf(r).startsWith("SYSTEM_ERROR")).toBe(true);
    },
  );

  it("logs opening a review", async () => {
    const c = await server(notes([1, "Q1"]), asHost);
    await c.call("open_card_review", { note_ids: [1] });
    expect(events().at(-1)).toMatchObject({
      event: "review_opened",
      notes: 1,
      page_supported: true,
      host: "claude-desktop",
    });
  });

  it.each(["triage", "approval"])("passes stage %s to the page", async (stage) => {
    const c = await server(notes([1, "Q1"]));
    const r = await c.call("open_card_review", { note_ids: [1], stage });
    expect((r.structuredContent as any).stage).toBe(stage);
  });

  it("errors on an unknown stage", async () => {
    const r = await (await server()).call("open_card_review", { note_ids: [1], stage: "vibes" });
    expect(r.isError).toBe(true);
  });

  it("names the server on every event", async () => {
    // Regression: a page_fetched line appeared with no hint which copy wrote it.
    const c = await server(notes([1, "Q1"]));
    await c.client.readResource({ uri: CARD_REVIEW_URI });
    await c.call("open_card_review", { note_ids: [1] });
    const [fetched, opened] = events().slice(-2);
    for (const line of [fetched, opened]) {
      expect(line.pid).toBe(process.pid);
      expect(typeof line.server).toBe("string");
      expect(line).toHaveProperty("host");
    }
    expect(fetched.event).toBe("page_fetched");
  });
});

describe("the decision log", () => {
  it("appends jsonl", async () => {
    const c = await server();
    const out = await c.text("record_card_decisions", {
      decisions: [
        { note_id: 1, decision: "bad" },
        { note_id: 2, decision: "ok", comment: "hint gives it away" },
      ],
    });
    await c.text("record_card_decisions", { decisions: [{ note_id: 3, decision: "keep_original" }] });
    const lines = readFileSync(decisions, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.map((x) => x.note_id)).toEqual([1, 2, 3]);
    expect(lines[1].comment).toBe("hint gives it away");
    expect(lines.every((x) => "recorded_at" in x)).toBe(true);
    expect(out).toContain("2 decisions");
    expect(out).toContain("1 bad");
    expect(out).toContain("1 ok");
    expect(events().at(-1)).toMatchObject({ event: "decisions_recorded", count: 1 });
  });

  // Skip went: leaving a note undecided already means "later".
  it("refuses skip", async () => {
    const out = await (await server()).text("record_card_decisions", {
      decisions: [{ note_id: 1, decision: "skip" }],
    });
    expect(out).toMatch(/SYSTEM_ERROR|validation|Invalid/i);
  });

  it.each(["bad", "ok", "suspend", "approve", "rework", "keep_original"])("accepts %s", async (word) => {
    const out = await (await server()).text("record_card_decisions", {
      decisions: [{ note_id: 1, decision: word }],
    });
    expect(out.startsWith("SYSTEM_ERROR")).toBe(false);
  });

  // Regression: "reject" meant "keep" at triage and "redo" at approval. The
  // schema enum refuses it before the handler runs, as pydantic does.
  it.each(["maybe", "reject"])("refuses unknown verdict %s", async (word) => {
    const r = await (await server()).call("record_card_decisions", {
      decisions: [{ note_id: 1, decision: word }],
    });
    expect(r.isError).toBe(true);
    expect(existsSync(decisions)).toBe(false);
  });

  it("never lets an event-log failure break a tool", () => {
    const blocker = path.join(dir, "a-file");
    writeFileSync(blocker, "x");
    vi.stubEnv("ANKI_DECISIONS_FILE", path.join(blocker, "decisions.jsonl"));
    expect(() => logUiEvent("page_fetched")).not.toThrow();
  });
});

describe("hostPageSupport", () => {
  it("accepts a host that advertises MCP Apps", () => {
    expect(hostPageSupport({ ...UI_CAPS, name: "claude-desktop" })).toEqual([true, "claude-desktop"]);
  });
  it.each([
    [{}],
    [{ extensions: {} }],
    [{ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/plain"] } } }],
    [{ extensions: { "io.modelcontextprotocol/ui": "yes" } }],
  ])("rejects a host without the extension (%#)", (caps) => {
    expect(hostPageSupport({ ...caps, name: "cowork" })[0]).toBe(false);
  });
  it("treats an unknown host as unsupported", () => {
    expect(hostPageSupport(null)).toEqual([false, "unknown"]);
  });
});
