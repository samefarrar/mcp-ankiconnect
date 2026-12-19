/** Port of tests/test_ankiconnect_client.py and tests/test_timeouts.py. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  AnkiAction,
  AnkiConnectClient,
  cardValueError,
  classifyFetchError,
} from "../src/client.js";
import { TIMEOUTS } from "../src/config.js";
import { AnkiConnectionError, ValueError } from "../src/exceptions.js";
import { ankiError, fakeAnki, refused, timedOut, URL, type FakeAnki } from "./helpers.js";

function clientFor(anki: FakeAnki, sleep = vi.fn(async () => {})) {
  return { client: new AnkiConnectClient({ baseUrl: URL, fetch: anki.fetch, sleep }), sleep };
}

describe("invoke", () => {
  it("posts action, version 6 and params to the base URL", async () => {
    const anki = fakeAnki({ deckNames: ["Default", "Spanish"] });
    const { client } = clientFor(anki);
    expect(await client.deckNames()).toEqual(["Default", "Spanish"]);
    expect(anki.calls[0].body).toEqual({ action: "deckNames", version: 6, params: {} });
  });

  it("returns a bare (unwrapped) reply as the result", async () => {
    const fetch = async () => new Response(JSON.stringify(["a"]), { status: 200 });
    const client = new AnkiConnectClient({ baseUrl: URL, fetch });
    expect(await client.deckNames()).toEqual(["a"]);
  });

  it("raises ValueError for an AnkiConnect error", async () => {
    const anki = fakeAnki({ addNote: () => { throw ankiError("deck was not found"); } });
    const { client } = clientFor(anki);
    const error = await client.addNote({}).catch((e) => e);
    expect(error).toBeInstanceOf(ValueError);
    expect(error.message).toBe("AnkiConnect error: deck was not found");
  });

  it("raises a plain Error for an HTTP error status", async () => {
    const fetch = async () => new Response("Forbidden", { status: 403 });
    const client = new AnkiConnectClient({ baseUrl: URL, fetch });
    const error = await client.deckNames().catch((e) => e);
    expect(error).not.toBeInstanceOf(ValueError);
    expect(error).not.toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toBe("AnkiConnect request failed with status 403: Forbidden");
  });

  it("raises ValueError when the reply is not JSON", async () => {
    const fetch = async () => new Response("<html>", { status: 200 });
    const client = new AnkiConnectClient({ baseUrl: URL, fetch });
    await expect(client.deckNames()).rejects.toBeInstanceOf(ValueError);
  });

  it("sends ANKI_CONNECT_API_KEY as `key`", async () => {
    vi.stubEnv("ANKI_CONNECT_API_KEY", "secret");
    const anki = fakeAnki({ deckNames: [] });
    await clientFor(anki).client.deckNames();
    expect(anki.calls[0].body.key).toBe("secret");
  });
});

describe("retry (test_timeouts.py)", () => {
  it("uses the configured timeouts", () => {
    expect(TIMEOUTS).toEqual({ connect: 5.0, read: 120.0, write: 30.0 });
  });

  it("raises AnkiConnectionError after 3 refused attempts, backing off 1 s then 2 s", async () => {
    const anki = fakeAnki({ deckNames: () => { throw refused(); } });
    const { client, sleep } = clientFor(anki);
    const error = await client.deckNames().catch((e) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toContain(`Unable to connect to AnkiConnect at ${URL} after 3 attempts.`);
    expect(error.message).toContain("ECONNREFUSED");
    expect(anki.calls).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[1], [2]]);
  });

  it("retries a timeout and succeeds", async () => {
    let n = 0;
    const anki = fakeAnki({
      deckNames: () => {
        if (n++ === 0) throw timedOut();
        return ["Default"];
      },
    });
    const { client, sleep } = clientFor(anki);
    expect(await client.deckNames()).toEqual(["Default"]);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("does not retry unexpected errors", async () => {
    const anki = fakeAnki({ deckNames: () => { throw new Error("boom"); } });
    const { client } = clientFor(anki);
    const error = await client.deckNames().catch((e) => e);
    expect(error.message).toBe("An unexpected error occurred during the AnkiConnect request: boom");
    expect(anki.calls).toHaveLength(1);
  });

  it("classifies fetch failures like httpx", () => {
    expect(classifyFetchError(refused())).toBe("connect");
    expect(classifyFetchError(timedOut())).toBe("timeout");
    expect(classifyFetchError(new TypeError("fetch failed"))).toBe("network");
    expect(classifyFetchError(new Error("boom"))).toBe("other");
  });
});

const OTHER_TESTS = new Set<string>([
  "deckNames",
  "storeMediaFile",
  "multi",
  "setSpecificValueOfCard",
]);

describe("typed wrappers forward to invoke", () => {
  const cases: [string, (c: AnkiConnectClient) => Promise<unknown>, string, Record<string, unknown>][] = [
    ["cardsInfo", (c) => c.cardsInfo([1]), "cardsInfo", { cards: [1] }],
    ["findCards", (c) => c.findCards("q"), "findCards", { query: "q" }],
    ["findNotes", (c) => c.findNotes("q"), "findNotes", { query: "q" }],
    ["notesInfo", (c) => c.notesInfo([2]), "notesInfo", { notes: [2] }],
    ["modelNames", (c) => c.modelNames(), "modelNames", {}],
    ["modelFieldNames", (c) => c.modelFieldNames("Basic"), "modelFieldNames", { modelName: "Basic" }],
    ["addNote", (c) => c.addNote({ deckName: "D" }), "addNote", { note: { deckName: "D" } }],
    ["answerCards", (c) => c.answerCards([{ cardId: 1, ease: 3 }]), "answerCards", { answers: [{ cardId: 1, ease: 3 }] }],
    ["updateNoteFields", (c) => c.updateNoteFields({ id: 1, fields: { Front: "x" } }), "updateNoteFields", { note: { id: 1, fields: { Front: "x" } } }],
    ["addTags", (c) => c.addTags([1], "a b"), "addTags", { notes: [1], tags: "a b" }],
    ["removeTags", (c) => c.removeTags([1], "a"), "removeTags", { notes: [1], tags: "a" }],
    ["suspend", (c) => c.suspend([1]), "suspend", { cards: [1] }],
    ["unsuspend", (c) => c.unsuspend([1]), "unsuspend", { cards: [1] }],
    ["areSuspended", (c) => c.areSuspended([1]), "areSuspended", { cards: [1] }],
    ["changeDeck", (c) => c.changeDeck([1], "D"), "changeDeck", { cards: [1], deck: "D" }],
    ["setDueDate", (c) => c.setDueDate([1], "3!"), "setDueDate", { cards: [1], days: "3!" }],
    ["forgetCards", (c) => c.forgetCards([1]), "forgetCards", { cards: [1] }],
    ["relearnCards", (c) => c.relearnCards([1]), "relearnCards", { cards: [1] }],
    ["getReviewsOfCards", (c) => c.getReviewsOfCards([1]), "getReviewsOfCards", { cards: [1] }],
    ["deleteNotes", (c) => c.deleteNotes([1]), "deleteNotes", { notes: [1] }],
    ["getTags", (c) => c.getTags(), "getTags", {}],
    ["createDeck", (c) => c.createDeck("D"), "createDeck", { deck: "D" }],
    ["sync", (c) => c.sync(), "sync", {}],
    ["cardReviews", (c) => c.cardReviews("D", 5), "cardReviews", { deck: "D", startID: 5 }],
    ["getNumCardsReviewedByDay", (c) => c.getNumCardsReviewedByDay(), "getNumCardsReviewedByDay", {}],
    ["retrieveMediaFile", (c) => c.retrieveMediaFile("a.png"), "retrieveMediaFile", { filename: "a.png" }],
    ["guiCurrentCard", (c) => c.guiCurrentCard(), "guiCurrentCard", {}],
    ["guiSelectedNotes", (c) => c.guiSelectedNotes(), "guiSelectedNotes", {}],
  ];
  it.each(cases)("%s", async (_name, run, action, params) => {
    const anki = fakeAnki({ [action]: "ok" });
    expect(await run(clientFor(anki).client)).toBe("ok");
    expect(anki.calls).toEqual([expect.objectContaining({ action, params })]);
  });

  it("covers every AnkiAction tested elsewhere in this file", () => {
    const covered = new Set(cases.map((c) => c[2]));
    const missing = Object.values(AnkiAction).filter(
      (a) => !covered.has(a) && !OTHER_TESTS.has(a),
    );
    expect(missing).toEqual([]);
  });

  it("storeMediaFile sends only the sources given", async () => {
    const anki = fakeAnki({ storeMediaFile: "a.png" });
    const { client } = clientFor(anki);
    await client.storeMediaFile({ filename: "a.png", url: "https://x/a.png" });
    await client.storeMediaFile({ filename: "a.png", data: "QUJD", path: null });
    expect(anki.calls.map((c) => c.params)).toEqual([
      { filename: "a.png", url: "https://x/a.png" },
      { filename: "a.png", data: "QUJD" },
    ]);
  });
});

describe("multi-based wrappers", () => {
  it("addNotesEach sends one addNote per note via multi and pairs results", async () => {
    let id = 100;
    const anki = fakeAnki({
      addNote: ({ note }: { note: { deckName: string } }) => {
        if (note.deckName === "bad") throw ankiError("deck was not found");
        return id++;
      },
    });
    const result = await clientFor(anki).client.addNotesEach([
      { deckName: "ok" },
      { deckName: "bad" },
    ]);
    expect(result).toEqual([[100, null], [null, "deck was not found"]]);
    expect(anki.calls).toHaveLength(1);
    expect(anki.calls[0].params.actions).toEqual([
      { action: "addNote", version: 6, params: { note: { deckName: "ok" } } },
      { action: "addNote", version: 6, params: { note: { deckName: "bad" } } },
    ]);
  });

  it("setCardValues sends ints and maps errors by card, in order", async () => {
    const anki = fakeAnki({
      setSpecificValueOfCard: ({ card }: { card: number }) =>
        card === 2 ? [true, [false, "factor rejected"]] : [true],
    });
    const values = new Map<number, Record<string, number | string>>([
      [3, { flags: "1" }],
      [2, { ivl: 10, factor: 2500 }],
    ]);
    const result = await clientFor(anki).client.setCardValues(values);
    expect([...result.entries()]).toEqual([[3, null], [2, "factor rejected"]]);
    const sent = (anki.calls[0].params.actions as { params: unknown }[]).map((a) => a.params);
    expect(sent).toEqual([
      { card: 3, keys: ["flags"], newValues: [1], warning_check: false },
      { card: 2, keys: ["ivl", "factor"], newValues: [10, 2500], warning_check: false },
    ]);
  });

  it("cardValueError reads every key", () => {
    expect(cardValueError([true, true], null)).toBeNull();
    expect(cardValueError(false, null)).toBe("invalid request");
    expect(cardValueError([true, [false, "x"]], null)).toBe("x");
    expect(cardValueError([false], null)).toBe("False");
    expect(cardValueError(null, "boom")).toBe("boom");
  });
});

describe("ANKI_WRITE_LOG journal", () => {
  it("journals the old note before a field edit", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "anki-")), "log.jsonl");
    vi.stubEnv("ANKI_WRITE_LOG", file);
    const anki = fakeAnki({ notesInfo: [{ noteId: 1, fields: {} }], updateNoteFields: null });
    await clientFor(anki).client.updateNoteFields({ id: 1, fields: { Front: "new" } });
    const entry = JSON.parse(readFileSync(file, "utf-8").trim());
    expect(entry.tool).toBe("update_note_fields");
    expect(entry.before).toEqual([{ noteId: 1, fields: {} }]);
    expect(anki.calls.map((c) => c.action)).toEqual(["notesInfo", "updateNoteFields"]);
  });

  it("journals the old cards before a reschedule", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "anki-")), "log.jsonl");
    vi.stubEnv("ANKI_WRITE_LOG", file);
    const anki = fakeAnki({ cardsInfo: [{ cardId: 5, due: 3 }], setDueDate: true });
    await clientFor(anki).client.setDueDate([5], "1");
    expect(JSON.parse(readFileSync(file, "utf-8").trim()).tool).toBe("set_due_date");
  });

  it("does not read old state without the env var", async () => {
    const anki = fakeAnki({ changeDeck: null });
    await clientFor(anki).client.changeDeck([1], "D");
    expect(anki.calls.map((c) => c.action)).toEqual(["changeDeck"]);
  });
});
