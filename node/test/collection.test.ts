/**
 * Port of tests/test_collection_tools.py and the sync cooldown test of
 * tests/test_remote_mode.py. AnkiConnect's HTTP layer is faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_STRUGGLING_SCAN } from "../src/config.js";
import {
  ankiToday,
  resetSyncCooldown,
  summariseReviewDays,
} from "../src/tools/collection.js";
import { ankiError, connectServer, fakeAnki } from "./helpers.js";

/** No decks, so the status report finds no reviews. */
const QUIET = { deckNames: [], cardReviews: [] };

beforeEach(() => resetSyncCooldown());

function note(front: string, deck = "Default") {
  return { deckName: deck, modelName: "Basic", fields: { Front: front } };
}

function card(cid: number, lapses: number, factor: number, front = "Q") {
  return {
    cardId: cid,
    note: cid * 10,
    deckName: "Default",
    modelName: "Basic",
    lapses,
    factor,
    interval: 2,
    fields: {
      Front: { value: `<div>${front}</div>`, order: 0 },
      Back: { value: "A", order: 1 },
    },
  };
}

describe("add_notes", () => {
  it("reports each note independently", async () => {
    let n = 0;
    const anki = fakeAnki({
      addNote: () => {
        n += 1;
        if (n === 2) throw ankiError("cannot create note because it is a duplicate");
        return n === 1 ? 111 : 333;
      },
    });
    const { text } = await connectServer(anki);
    const result = JSON.parse(await text("add_notes", { notes: [note("a"), note("b"), note("c")] }));
    const sent = anki.callsOf("multi")[0].params.actions as { params: { note: any } }[];
    expect(sent.map((a) => a.params.note.fields.Front)).toEqual(["a", "b", "c"]);
    expect(result.added).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.results[0]).toEqual({ index: 0, status: "added", noteId: 111 });
    expect(result.results[1].status).toBe("failed");
    expect(result.results[1].reason).toContain("duplicate");
    expect(result.results[2]).toEqual({ index: 2, status: "added", noteId: 333 });
  });

  it("applies the same field processing as add_note", async () => {
    const anki = fakeAnki({ addNote: 1 });
    const { text } = await connectServer(anki);
    await text("add_notes", { notes: [note("<math>x^2</math> and `code`")] });
    const payload = (anki.callsOf("multi")[0].params.actions as any[])[0].params.note;
    expect(payload.fields.Front).toBe("\\(x^2\\) and <code>code</code>");
    expect(payload.options.allowDuplicate).toBe(false);
    expect(payload.tags).toEqual([]);
  });

  it("keeps ids of saved notes when a later one fails", async () => {
    let n = 0;
    const anki = fakeAnki({
      addNote: () => {
        n += 1;
        if (n === 2) throw ankiError("could not fetch URL");
        return 1;
      },
    });
    const { text } = await connectServer(anki);
    const result = JSON.parse(await text("add_notes", { notes: [note("a"), note("b")] }));
    expect(result.results[0].noteId).toBe(1);
    expect(result.results[1].reason).toBe("could not fetch URL");
  });

  it("sends picture-only notes with their picture", async () => {
    const anki = fakeAnki({ addNote: 7 });
    const { text } = await connectServer(anki);
    const pic = [{ filename: "a.png", path: "/a.png", fields: ["Front"] }];
    const n = { deckName: "D", modelName: "Basic", fields: { Front: "" }, picture: pic };
    const result = JSON.parse(await text("add_notes", { notes: [n] }));
    expect((anki.callsOf("multi")[0].params.actions as any[])[0].params.note.picture).toEqual(pic);
    expect(result.added).toBe(1);
  });

  it("rejects empty and oversized batches", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect(await text("add_notes", { notes: [] })).toMatch(/^SYSTEM_ERROR:/);
    const many = Array.from({ length: 101 }, (_, i) => note(String(i)));
    expect(await text("add_notes", { notes: many })).toMatch(/^SYSTEM_ERROR:/);
    expect(anki.calls).toEqual([]);
  });

  it("rejects a note with an empty required key", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const result = await text("add_notes", {
      notes: [note("a"), { deckName: "D", modelName: "", fields: {} }],
    });
    expect(result).toBe("SYSTEM_ERROR: Invalid batch: note at index 1 is missing ['modelName', 'fields'].");
    expect(anki.calls).toEqual([]);
  });

  it("accepts the notes list sent as a JSON string", async () => {
    const anki = fakeAnki({ addNote: 5 });
    const { text } = await connectServer(anki);
    const result = JSON.parse(await text("add_notes", { notes: JSON.stringify([note("a")]) }));
    expect(result.added).toBe(1);
  });
});

describe("delete_notes", () => {
  it("requires explicit confirmation", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const result = await text("delete_notes", { note_ids: [1, 2] });
    expect(result).toMatch(/^SYSTEM_ERROR:/);
    expect(result).toContain("confirm");
    expect(anki.calls).toEqual([]);
  });

  it("deletes when confirmed", async () => {
    const anki = fakeAnki({ deleteNotes: null });
    const { text } = await connectServer(anki);
    const result = await text("delete_notes", { note_ids: [1, 2], confirm: true });
    expect(anki.callsOf("deleteNotes")[0].params).toEqual({ notes: [1, 2] });
    expect(result).toBe("Deleted 2 note(s) and all their cards.");
  });

  it("rejects an empty list", async () => {
    const { text } = await connectServer(fakeAnki());
    expect(await text("delete_notes", { note_ids: [], confirm: true })).toMatch(/^SYSTEM_ERROR:/);
  });
});

describe("list_tags / create_deck / sync", () => {
  it("filters tags case-insensitively", async () => {
    const { text } = await connectServer(
      fakeAnki({ getTags: ["Spanish::verbs", "french", "spanish::nouns"] }),
    );
    const result = await text("list_tags", { contains: "SPANISH" });
    expect(result).toBe("2 tag(s): Spanish::verbs, spanish::nouns");
  });

  it("reports when none match", async () => {
    const { text } = await connectServer(fakeAnki({ getTags: ["a"] }));
    expect(await text("list_tags", { contains: "zzz" })).toBe("No tags found containing 'zzz'.");
    expect(await text("list_tags", {})).toBe("1 tag(s): a");
  });

  it("create_deck returns the deck id", async () => {
    const anki = fakeAnki({ createDeck: 1234 });
    const { text } = await connectServer(anki);
    const result = await text("create_deck", { deck: " Spanish::Verbs " });
    expect(anki.callsOf("createDeck")[0].params).toEqual({ deck: "Spanish::Verbs" });
    expect(result).toBe("Deck 'Spanish::Verbs' is ready (ID 1234).");
  });

  it("create_deck rejects a blank name", async () => {
    const { text } = await connectServer(fakeAnki());
    expect(await text("create_deck", { deck: "  " })).toMatch(/^SYSTEM_ERROR:/);
  });

  it("sync invokes Anki's sync and reports status", async () => {
    const anki = fakeAnki({ sync: null, ...QUIET });
    const { text } = await connectServer(anki);
    const out = JSON.parse(await text("sync"));
    expect(out.sync).toBe("done");
    expect(out.reviewed_today).toBe(0);
    expect(anki.callsOf("sync")).toHaveLength(1);
  });

  it("sync cooldown skips a second sync", async () => {
    vi.stubEnv("ANKI_SYNC_COOLDOWN", "60");
    const anki = fakeAnki({ sync: null, ...QUIET });
    const { text } = await connectServer(anki);
    await text("sync");
    expect(await text("sync")).toContain("skipped");
    expect(anki.callsOf("sync")).toHaveLength(1);
  });

  it("sync without a cooldown always syncs", async () => {
    const anki = fakeAnki({ sync: null, ...QUIET });
    const { text } = await connectServer(anki);
    await text("sync");
    await text("sync");
    expect(anki.callsOf("sync")).toHaveLength(2);
  });
});

describe("review stats", () => {
  const rows = (): [string, number][] => [
    ["2026-11-23", 40],
    ["2026-11-22", 20],
    ["2026-11-21", 10],
    ["2026-11-19", 5],
    ["2026-10-01", 99], // outside a 7-day window
  ];

  it("counts window and streak", () => {
    const out = summariseReviewDays(rows(), "2026-11-23", 7);
    expect(out.get("reviewed_today")).toBe(40);
    expect(out.get("total_in_window")).toBe(75);
    expect(out.get("active_days")).toBe(4);
    expect(out.get("current_streak_days")).toBe(3);
    const daily = out.get("daily") as Map<string, unknown>[];
    expect(Object.fromEntries(daily[0])).toEqual({ date: "2026-11-19", reviews: 5 });
    expect(Object.fromEntries(daily.at(-1)!)).toEqual({ date: "2026-11-23", reviews: 40 });
  });

  it("streak survives until today is reviewed", () => {
    const out = summariseReviewDays([["2026-11-22", 3], ["2026-11-21", 3]], "2026-11-23", 14);
    expect(out.get("reviewed_today")).toBe(0);
    expect(out.get("current_streak_days")).toBe(2);
  });

  it("a broken streak is zero", () => {
    const out = summariseReviewDays([["2026-11-20", 3]], "2026-11-23", 14);
    expect(out.get("current_streak_days")).toBe(0);
  });

  it("anki today respects the day rollover", () => {
    expect(ankiToday(new Date(2026, 10, 23, 1, 0), 4)).toBe("2026-11-22");
    expect(ankiToday(new Date(2026, 10, 23, 4, 0), 4)).toBe("2026-11-23");
  });

  it("returns a JSON summary", async () => {
    const { text } = await connectServer(fakeAnki({ getNumCardsReviewedByDay: [] }));
    const raw = await text("get_review_stats", { days: 7 });
    expect(JSON.parse(raw)).toMatchObject({ window_days: 7, total_in_window: 0 });
    // Python's float repr and compact separators.
    expect(raw).toContain('"average_per_day": 0.0');
  });

  it("rounds the average like Python", () => {
    const out = summariseReviewDays([["2026-11-23", 1]], "2026-11-23", 8);
    expect(out.get("average_per_day")).toMatchObject({ value: 0.1 }); // 0.125 -> 0.1
  });

  it("rejects a non-positive window", async () => {
    const { text } = await connectServer(fakeAnki());
    expect(await text("get_review_stats", { days: 0 })).toMatch(/^SYSTEM_ERROR:/);
  });
});

describe("find_struggling_cards", () => {
  it("sorts by lapses then ease", async () => {
    const anki = fakeAnki({
      findCards: [1, 2, 3],
      cardsInfo: [
        card(1, 4, 2500),
        card(2, 8, 2500),
        card(3, 4, 1300, "hardest"),
      ],
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("find_struggling_cards", { min_lapses: 3, limit: 2 }));
    const query = anki.callsOf("findCards")[0].params.query as string;
    expect(query).toContain("prop:lapses>=3");
    expect(query).toContain("-is:suspended");
    expect(payload.cards.map((c: any) => c.cardId)).toEqual([2, 3]);
    expect(payload.cards[1].preview).toBe("hardest");
    expect(payload.cards[1].ease).toBe(1.3);
    expect(payload.total_matching).toBe(3);
  });

  it("prints ease as a Python float", async () => {
    const anki = fakeAnki({ findCards: [1], cardsInfo: [card(1, 4, 2000)] });
    const { text } = await connectServer(anki);
    expect(await text("find_struggling_cards", {})).toContain('"ease": 2.0');
  });

  it("raises the threshold instead of truncating", async () => {
    const huge = Array.from({ length: MAX_STRUGGLING_SCAN + 100 }, (_, i) => i);
    const replies = [huge, [7, 8, 9]];
    const anki = fakeAnki({
      findCards: () => replies.shift(),
      cardsInfo: [card(7, 9, 2500), card(8, 5, 2500)],
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("find_struggling_cards", { min_lapses: 3, limit: 2 }));
    expect(anki.callsOf("findCards")[1].params.query).toContain("prop:lapses>=4");
    expect(anki.callsOf("cardsInfo")[0].params).toEqual({ cards: [7, 8, 9] });
    expect(payload.total_matching).toBe(huge.length);
    expect(payload.cards.map((c: any) => c.cardId)).toEqual([7, 8]);
  });

  it("keeps the worst cards when narrowing overshoots", async () => {
    const wide = Array.from({ length: MAX_STRUGGLING_SCAN + 49 }, (_, i) => i + 1);
    const worst = [MAX_STRUGGLING_SCAN + 40]; // last by ID: a naive cut drops it
    const replies = [wide, worst];
    const anki = fakeAnki({ findCards: () => replies.shift(), cardsInfo: [] });
    const { text } = await connectServer(anki);
    await text("find_struggling_cards", { min_lapses: 3, limit: 10 });
    const scanned = anki.callsOf("cardsInfo")[0].params.cards as number[];
    expect(scanned).toHaveLength(MAX_STRUGGLING_SCAN);
    expect(scanned[0]).toBe(worst[0]);
  });

  it("filters by deck", async () => {
    const anki = fakeAnki({ findCards: [] });
    const { text } = await connectServer(anki);
    const result = await text("find_struggling_cards", { deck: "Spanish" });
    expect(anki.callsOf("findCards")[0].params.query).toContain('"deck:Spanish"');
    expect(result).toBe("No struggling cards with ≥3 lapses in deck 'Spanish'.");
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
  });
});

describe("retrieve_media_file", () => {
  it("returns image content", async () => {
    const raw = Buffer.from("\x89PNG\r\n\x1a\nfake", "latin1");
    const { call } = await connectServer(fakeAnki({ retrieveMediaFile: raw.toString("base64") }));
    const result = await call("retrieve_media_file", { filename: "diagram.png" });
    expect(result.content).toEqual([
      { type: "image", data: raw.toString("base64"), mimeType: "image/png" },
    ]);
    expect(result.structuredContent).toBeUndefined();
  });

  it("maps jpg to image/jpeg", async () => {
    const { call } = await connectServer(fakeAnki({ retrieveMediaFile: "AAAA" }));
    const result = await call("retrieve_media_file", { filename: "a.b.JPG" });
    expect(result.content[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
  });

  it("reports a missing file", async () => {
    const { text } = await connectServer(fakeAnki({ retrieveMediaFile: false }));
    expect(await text("retrieve_media_file", { filename: "nope.png" })).toBe(
      "SYSTEM_ERROR: Media file 'nope.png' not found in Anki's media folder.",
    );
  });

  it("describes non-image files", async () => {
    const enc = Buffer.from("ID3audio").toString("base64");
    const { text } = await connectServer(fakeAnki({ retrieveMediaFile: enc }));
    expect(await text("retrieve_media_file", { filename: "word.mp3" })).toBe(
      `'word.mp3' exists (~${Math.floor((enc.length * 3) / 4)} bytes) but is not an image.`,
    );
  });

  it("does not return SVG as an image", async () => {
    const enc = Buffer.from("<svg/>").toString("base64");
    const { text } = await connectServer(fakeAnki({ retrieveMediaFile: enc }));
    expect(await text("retrieve_media_file", { filename: "diagram.svg" })).toContain("not an image");
  });

  it("reports undecodable image data", async () => {
    const { text } = await connectServer(fakeAnki({ retrieveMediaFile: "AAAAA" }));
    expect(await text("retrieve_media_file", { filename: "a.png" })).toMatch(
      /^SYSTEM_ERROR: Could not decode media file 'a.png': /,
    );
  });
});

describe("get_gui_context", () => {
  it("returns the current card and selection", async () => {
    const gui = card(5, 0, 2500) as Record<string, unknown>;
    delete gui.note; // guiCurrentCard has no "note" key
    const anki = fakeAnki({
      guiCurrentCard: gui,
      cardsInfo: [card(5, 0, 2500)],
      guiSelectedNotes: [10, 20],
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("get_gui_context"));
    expect(anki.callsOf("cardsInfo")[0].params).toEqual({ cards: [5] });
    expect(payload.current_review_card.cardId).toBe(5);
    expect(payload.current_review_card.noteId).toBe(50);
    expect(payload.current_review_card.fields).toEqual({ Front: "Q", Back: "A" });
    expect(payload.selected_note_ids).toEqual([10, 20]);
    expect(payload.hint).toBeUndefined();
  });

  it("tolerates an inactive reviewer and browser", async () => {
    const { text } = await connectServer(fakeAnki({ guiCurrentCard: null, guiSelectedNotes: [] }));
    const payload = JSON.parse(await text("get_gui_context"));
    expect(payload.current_review_card).toBeNull();
    expect(payload.selected_note_ids).toEqual([]);
    expect(payload.hint).toContain("Nothing open");
  });

  it("returns SYSTEM_ERROR text on an AnkiConnect error", async () => {
    const anki = fakeAnki({
      guiCurrentCard: () => {
        throw ankiError("boom");
      },
    });
    const { text } = await connectServer(anki);
    expect(await text("get_gui_context")).toMatch(/^SYSTEM_ERROR:/);
  });
});
