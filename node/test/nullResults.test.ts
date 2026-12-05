/**
 * AnkiConnect can answer `{"result": null}` (seen against a stub server in the
 * smoke run). Where Python tests `if not x`, None counts as empty and the tool
 * returns its "nothing found" text; the port must not crash on `null.length`.
 */
import { describe, expect, it } from "vitest";

import { connectServer, fakeAnki } from "./helpers.js";

describe("a null result from AnkiConnect reads as empty, as Python's `if not`", () => {
  it("inspect_cards by note_ids returns no cards", async () => {
    const { text } = await connectServer(fakeAnki({ findCards: null }));
    expect(await text("inspect_cards", { note_ids: [101] })).toBe('{"cards": []}');
  });

  it("get_examples reports no example notes", async () => {
    const { text } = await connectServer(fakeAnki({ findNotes: null }));
    expect(await text("get_examples", {})).toBe(
      "No example notes found matching criteria (Sample: random, Deck: Any).",
    );
  });

  it("list_tags reports no tags", async () => {
    const { text } = await connectServer(fakeAnki({ getTags: null }));
    expect(await text("list_tags", {})).toBe("No tags found.");
  });
});
