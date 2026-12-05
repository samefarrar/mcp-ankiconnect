/** Port of tests/test_edit_tools.py and the reschedule journal test of test_remote_mode.py. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { formatReviewEntry, queueLabel } from "../src/tools/edit.js";
import { ankiError, connectServer, fakeAnki, refused } from "./helpers.js";

const CARD = {
  cardId: 100,
  note: 200,
  deckName: "Default",
  modelName: "Basic",
  queue: 2,
  type: 2,
  factor: 2500,
  interval: 14,
  reps: 20,
  lapses: 1,
  due: 365,
  mod: 1730481234,
};

function blank(cardId: number, due: number, deck = "D") {
  return {
    cardId,
    note: 200,
    deckName: deck,
    modelName: "M",
    queue: 0,
    type: 0,
    factor: 0,
    interval: 0,
    reps: 0,
    lapses: 0,
    due,
    mod: due === 0 ? 0 : 1730481234,
  };
}

describe("helpers", () => {
  it("queueLabel known values", () => {
    expect([0, 1, 2, 3, -1, -2, -3, 999].map(queueLabel)).toEqual([
      "new",
      "learn",
      "review",
      "day_learn",
      "suspended",
      "buried_sched",
      "buried_user",
      "unknown",
    ]);
  });

  it("formatReviewEntry translates ease and timestamp", () => {
    const out = formatReviewEntry({ id: 1730481234567, ease: 3, ivl: 14, time: 4200 });
    expect(out.ease).toBe("good");
    expect(out.interval_days).toBe(14);
    expect(out.time_taken_ms).toBe(4200);
    expect(out.reviewed_at_iso).toBe("2024-11-01T17:13:54.567000+00:00");
  });
});

describe("inspect_cards", () => {
  it("requires exactly one of card_ids or note_ids", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const result = await text("inspect_cards");
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result).toContain("card_ids");
    expect(result).toContain("note_ids");
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
    expect((await text("inspect_cards", { card_ids: [1], note_ids: [2] })).startsWith("SYSTEM_ERROR:")).toBe(
      true,
    );
  });

  it("returns identity, state and scheduling by default", async () => {
    const anki = fakeAnki({ cardsInfo: [CARD], areSuspended: [false] });
    const { text } = await connectServer(anki);
    const raw = await text("inspect_cards", { card_ids: [100] });
    const card = JSON.parse(raw).cards[0];
    expect(card).toMatchObject({
      cardId: 100,
      noteId: 200,
      deck: "Default",
      suspended: false,
      queue_label: "review",
      ease: 2.5,
      interval: 14,
      reps: 20,
      lapses: 1,
      raw_due: 365,
    });
    for (const k of ["modified_iso", "reviews", "last_review_iso", "fields"]) {
      expect(card).not.toHaveProperty(k);
    }
    expect(raw).toContain('"ease": 2.5');
    expect(anki.callsOf("getReviewsOfCards")).toHaveLength(0);
    expect(anki.callsOf("notesInfo")).toHaveLength(0);
  });

  it("prints a whole-number ease as a Python float", async () => {
    const anki = fakeAnki({ cardsInfo: [{ ...CARD, factor: 2000 }], areSuspended: [false] });
    const { text } = await connectServer(anki);
    expect(await text("inspect_cards", { card_ids: [100] })).toContain('"ease": 2.0');
  });

  it("properties=all includes every category", async () => {
    const anki = fakeAnki({
      cardsInfo: [CARD],
      areSuspended: [false],
      getReviewsOfCards: { "100": [{ id: 1730481234567, ease: 4, ivl: 14, time: 3000 }] },
      notesInfo: [
        {
          noteId: 200,
          modelName: "Basic",
          tags: ["foo"],
          fields: {
            Front: { value: "<div>Q1</div>", order: 0 },
            Back: { value: "A1", order: 1 },
          },
        },
      ],
    });
    const { text } = await connectServer(anki);
    const card = JSON.parse(await text("inspect_cards", { card_ids: [100], properties: ["all"] })).cards[0];
    expect(card.cardId).toBe(100);
    expect(card.queue_label).toBe("review");
    expect(card.ease).toBe(2.5);
    expect(card.modified_iso).toBe("2024-11-01T17:13:54+00:00");
    expect(card.reviews).toHaveLength(1);
    expect(card.last_review_iso).toBe(card.reviews[0].reviewed_at_iso);
    expect(card.fields).toEqual({ Front: "Q1", Back: "A1" });
    expect(anki.callsOf("notesInfo")).toHaveLength(1);
    expect(anki.callsOf("notesInfo")[0].params).toEqual({ notes: [200] });
  });

  it("a property subset excludes other categories", async () => {
    const anki = fakeAnki({ cardsInfo: [CARD], areSuspended: [false] });
    const { text } = await connectServer(anki);
    const card = JSON.parse(await text("inspect_cards", { card_ids: [100], properties: ["identity"] })).cards[0];
    expect(Object.keys(card).sort()).toEqual(["cardId", "deck", "modelName", "noteId"]);
    expect(anki.callsOf("getReviewsOfCards")).toHaveLength(0);
    expect(anki.callsOf("notesInfo")).toHaveLength(0);
  });

  it("an unknown property returns an error with Python's list repr", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const result = await text("inspect_cards", { card_ids: [100], properties: ["bogus"] });
    expect(result).toBe(
      "SYSTEM_ERROR: Unknown property categories: ['bogus']. Valid options: " +
        "['all', 'fields', 'history', 'identity', 'scheduling', 'state', 'timestamps'].",
    );
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
  });

  it("fields dedupes the notesInfo call across cards of one note", async () => {
    const anki = fakeAnki({
      cardsInfo: [blank(100, 0), blank(101, 0)],
      areSuspended: [false, false],
      notesInfo: [
        { noteId: 200, modelName: "M", tags: [], fields: { Front: { value: "shared", order: 0 } } },
      ],
    });
    const { text } = await connectServer(anki);
    await text("inspect_cards", { card_ids: [100, 101], properties: ["identity", "fields"] });
    expect(anki.callsOf("notesInfo")).toHaveLength(1);
    expect(anki.callsOf("notesInfo")[0].params).toEqual({ notes: [200] });
  });

  it("note_ids resolve through findCards", async () => {
    const anki = fakeAnki({
      findCards: [100, 101],
      cardsInfo: [blank(100, 5), blank(101, 6)],
      areSuspended: [false, false],
    });
    const { text } = await connectServer(anki);
    await text("inspect_cards", { note_ids: [200] });
    expect(anki.callsOf("findCards")[0].params).toEqual({ query: "nid:200" });
    expect(anki.callsOf("cardsInfo")[0].params).toEqual({ cards: [100, 101] });
  });

  it("note_ids with no cards return an empty list", async () => {
    const { text } = await connectServer(fakeAnki({ findCards: [] }));
    expect(await text("inspect_cards", { note_ids: [200] })).toBe('{"cards": []}');
  });

  it("empty id lists are errors", async () => {
    const { text } = await connectServer(fakeAnki());
    expect(await text("inspect_cards", { note_ids: [] })).toBe("SYSTEM_ERROR: `note_ids` must not be empty.");
    expect(await text("inspect_cards", { card_ids: [] })).toBe("SYSTEM_ERROR: `card_ids` must not be empty.");
  });

  it("include_history adds reviews and last_review_iso", async () => {
    const anki = fakeAnki({
      cardsInfo: [{ ...CARD, reps: 2 }],
      areSuspended: [false],
      getReviewsOfCards: {
        "100": [
          { id: 1730000000000, ease: 3, ivl: 7, time: 4000 },
          { id: 1730481234567, ease: 4, ivl: 14, time: 3000 },
        ],
      },
    });
    const { text } = await connectServer(anki);
    const card = JSON.parse(await text("inspect_cards", { card_ids: [100], include_history: true })).cards[0];
    expect(card.reviews).toHaveLength(2);
    expect(card.last_review_iso).toBe(card.reviews[1].reviewed_at_iso);
    expect(card.reviews[1].ease).toBe("easy");
  });

  it("accepts card_ids sent as a JSON string, as FastMCP does", async () => {
    const anki = fakeAnki({ cardsInfo: [CARD], areSuspended: [false] });
    const { text } = await connectServer(anki);
    const card = JSON.parse(await text("inspect_cards", { card_ids: "[100]" })).cards[0];
    expect(card.cardId).toBe(100);
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      cardsInfo: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expect((await text("inspect_cards", { card_ids: [100] })).startsWith("SYSTEM_ERROR: Cannot connect to Anki")).toBe(
      true,
    );
  });
});

describe("update_note_fields", () => {
  it("rejects an empty fields dict", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const result = await text("update_note_fields", { note_id: 200, fields: {} });
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result.toLowerCase()).toContain("fields");
    expect(anki.callsOf("updateNoteFields")).toHaveLength(0);
  });

  it("processes content and calls the client", async () => {
    const anki = fakeAnki({ updateNoteFields: null });
    const { text } = await connectServer(anki);
    const result = await text("update_note_fields", {
      note_id: 200,
      fields: { Front: "What is `x`?", Back: "<math>x = 1</math>" },
    });
    expect(anki.callsOf("updateNoteFields")).toHaveLength(1);
    const note = (anki.callsOf("updateNoteFields")[0].params as { note: any }).note;
    expect(note.id).toBe(200);
    expect(note.fields.Front).toBe("What is <code>x</code>?");
    expect(note.fields.Back).toBe("\\(x = 1\\)");
    expect(result).toBe("Updated note 200. Fields modified: Back, Front.");
  });

  it("returns an API error as SYSTEM_ERROR", async () => {
    const anki = fakeAnki({
      updateNoteFields: () => {
        throw ankiError("note was not found");
      },
    });
    const { text } = await connectServer(anki);
    const result = await text("update_note_fields", { note_id: 999, fields: { Front: "hi" } });
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result).toContain("note was not found");
  });
});

describe("update_note_tags", () => {
  const tagAnki = () => fakeAnki({ addTags: null, removeTags: null });

  it("requires add or remove", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    expect((await text("update_note_tags", { note_ids: [1, 2] })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(anki.calls).toHaveLength(0);
  });

  it("rejects empty note_ids", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    expect((await text("update_note_tags", { note_ids: [], add: ["x"] })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(anki.calls).toHaveLength(0);
  });

  it("rejects tags in both add and remove", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    const result = await text("update_note_tags", { note_ids: [1], add: ["draft"], remove: ["draft"] });
    expect(result).toBe("SYSTEM_ERROR: Tags appear in both `add` and `remove`: draft.");
    expect(anki.calls).toHaveLength(0);
  });

  it("add only", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    const result = await text("update_note_tags", { note_ids: [1, 2], add: ["physics", "mechanics"] });
    expect(anki.callsOf("addTags")[0].params).toEqual({ notes: [1, 2], tags: "physics mechanics" });
    expect(anki.callsOf("removeTags")).toHaveLength(0);
    expect(result).toBe("Updated tags on 2 notes — added: [physics, mechanics].");
  });

  it("remove only", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    const result = await text("update_note_tags", { note_ids: [1], remove: ["draft"] });
    expect(anki.callsOf("removeTags")[0].params).toEqual({ notes: [1], tags: "draft" });
    expect(anki.callsOf("addTags")).toHaveLength(0);
    expect(result).toBe("Updated tags on 1 notes — removed: [draft].");
  });

  it("add and remove", async () => {
    const anki = tagAnki();
    const { text } = await connectServer(anki);
    const result = await text("update_note_tags", {
      note_ids: [1, 2, 3],
      add: ["reviewed"],
      remove: ["draft", "todo"],
    });
    expect(anki.callsOf("addTags")[0].params).toEqual({ notes: [1, 2, 3], tags: "reviewed" });
    expect(anki.callsOf("removeTags")[0].params).toEqual({ notes: [1, 2, 3], tags: "draft todo" });
    expect(result).toBe("Updated tags on 3 notes — added: [reviewed]; removed: [draft, todo].");
  });
});

describe("set_suspended", () => {
  it("rejects empty card_ids", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect((await text("set_suspended", { card_ids: [], suspended: true })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(anki.calls).toHaveLength(0);
  });

  it("true suspends", async () => {
    const anki = fakeAnki({ suspend: true, unsuspend: true });
    const { text } = await connectServer(anki);
    const result = await text("set_suspended", { card_ids: [10, 11, 12], suspended: true });
    expect(anki.callsOf("suspend")[0].params).toEqual({ cards: [10, 11, 12] });
    expect(anki.callsOf("unsuspend")).toHaveLength(0);
    expect(result).toBe("Suspended 3 card(s).");
  });

  it("false unsuspends", async () => {
    const anki = fakeAnki({ suspend: true, unsuspend: true });
    const { text } = await connectServer(anki);
    const result = await text("set_suspended", { card_ids: [10], suspended: false });
    expect(anki.callsOf("unsuspend")[0].params).toEqual({ cards: [10] });
    expect(anki.callsOf("suspend")).toHaveLength(0);
    expect(result).toBe("Unsuspended 1 card(s).");
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      suspend: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expect((await text("set_suspended", { card_ids: [10], suspended: true })).startsWith(
      "SYSTEM_ERROR: Cannot connect to Anki",
    )).toBe(true);
  });
});

describe("change_deck", () => {
  it("rejects empty card_ids and empty deck", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect((await text("change_deck", { card_ids: [], deck: "Spanish" })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect((await text("change_deck", { card_ids: [10], deck: "" })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(anki.calls).toHaveLength(0);
  });

  it("moves the cards", async () => {
    const anki = fakeAnki({ changeDeck: null });
    const { text } = await connectServer(anki);
    const result = await text("change_deck", { card_ids: [10, 11], deck: "Spanish::Verbs" });
    expect(anki.callsOf("changeDeck")[0].params).toEqual({ cards: [10, 11], deck: "Spanish::Verbs" });
    expect(result).toBe("Moved 2 card(s) to deck 'Spanish::Verbs'.");
  });
});

describe("reschedule_cards", () => {
  const schedAnki = () => fakeAnki({ setDueDate: true, forgetCards: null, relearnCards: null });

  it("rejects empty card_ids", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    expect((await text("reschedule_cards", { card_ids: [], mode: "forget" })).startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(anki.calls).toHaveLength(0);
  });

  it("set_due requires due", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    const result = await text("reschedule_cards", { card_ids: [10], mode: "set_due" });
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result.toLowerCase()).toContain("due");
    expect(anki.calls).toHaveLength(0);
  });

  it("set_due happy path", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    const result = await text("reschedule_cards", { card_ids: [10, 11], mode: "set_due", due: "1-7" });
    expect(anki.callsOf("setDueDate")[0].params).toEqual({ cards: [10, 11], days: "1-7" });
    expect(result).toBe("Set due date '1-7' on 2 card(s).");
  });

  it("forget happy path", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    const result = await text("reschedule_cards", { card_ids: [10], mode: "forget" });
    expect(anki.callsOf("forgetCards")[0].params).toEqual({ cards: [10] });
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
    expect(anki.callsOf("relearnCards")).toHaveLength(0);
    expect(result).toBe("Forgot (reset to new) 1 card(s).");
  });

  it("relearn happy path", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    const result = await text("reschedule_cards", { card_ids: [10], mode: "relearn" });
    expect(anki.callsOf("relearnCards")[0].params).toEqual({ cards: [10] });
    expect(anki.callsOf("forgetCards")).toHaveLength(0);
    expect(result).toBe("Moved 1 card(s) into the relearn queue.");
  });

  it("ignores due for a non-set_due mode", async () => {
    const anki = schedAnki();
    const { text } = await connectServer(anki);
    const result = await text("reschedule_cards", { card_ids: [10], mode: "forget", due: "1" });
    expect(anki.callsOf("forgetCards")).toHaveLength(1);
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(false);
  });

  it("journals the old cards before rescheduling (ANKI_WRITE_LOG)", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "anki-")), "writes.jsonl");
    vi.stubEnv("ANKI_WRITE_LOG", file);
    const anki = fakeAnki({ cardsInfo: [{ cardId: 5, due: 10, interval: 3 }], setDueDate: true });
    const { text } = await connectServer(anki);
    await text("reschedule_cards", { card_ids: [5], mode: "set_due", due: "0" });
    expect(anki.calls.map((c) => c.action)).toEqual(["cardsInfo", "setDueDate"]);
    expect(JSON.parse(readFileSync(file, "utf-8").trim()).before[0].due).toBe(10);
  });
});
