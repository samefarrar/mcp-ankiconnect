/** Port of tests/test_card_state_tools.py (set_card_flag, copy_scheduling, flags in inspect_cards). */
import { describe, expect, it } from "vitest";

import { ankiError, connectServer, fakeAnki, type FakeAnki } from "./helpers.js";

type Row = Record<string, unknown>;

function card(cid: number, extra: Row = {}): Row {
  return { cardId: cid, note: cid * 10, interval: 0, factor: 0, reps: 0, ...extra };
}

/** The setSpecificValueOfCard sub-actions sent inside `multi`, in order. */
function subWrites(anki: FakeAnki): Record<string, unknown>[] {
  return anki
    .callsOf("multi")
    .flatMap((c) => (c.params.actions as { action: string; params: Record<string, unknown> }[]))
    .filter((a) => a.action === "setSpecificValueOfCard")
    .map((a) => a.params);
}

/** setSpecificValueOfCard reports success for every write, like a healthy Anki. */
const writeOk = () => true;

describe("set_card_flag", () => {
  it("writes the flag number as an int", async () => {
    const anki = fakeAnki({
      setSpecificValueOfCard: writeOk,
      cardsInfo: [card(1, { flags: 1 }), card(2, { flags: 1 })],
    });
    const { text } = await connectServer(anki);
    await text("set_card_flag", { card_ids: [1, 2], flag: "red" });
    const writes = subWrites(anki);
    expect(writes).toEqual([
      { card: 1, keys: ["flags"], newValues: [1], warning_check: false },
      { card: 2, keys: ["flags"], newValues: [1], warning_check: false },
    ]);
    expect(writes.every((w) => Number.isInteger((w.newValues as number[])[0]))).toBe(true);
  });

  it("reports a silent no-op as unchanged", async () => {
    const anki = fakeAnki({
      setSpecificValueOfCard: writeOk,
      cardsInfo: [card(1, { flags: 3 }), card(2, { flags: 0 })],
    });
    const { text } = await connectServer(anki);
    const raw = await text("set_card_flag", { card_ids: [1, 2], flag: "green" });
    const payload = JSON.parse(raw);
    expect(payload.results[0]).toEqual({ cardId: 1, status: "set" });
    expect(payload.results[1]).toEqual({ cardId: 2, status: "unchanged", current_flag: "none" });
    expect(payload.set).toBe(1);
    expect(raw.startsWith('{"flag": "green", "set": 1, "results": [{"cardId": 1, "status": "set"}')).toBe(true);
  });

  it("reports missing cards", async () => {
    const anki = fakeAnki({ setSpecificValueOfCard: writeOk, cardsInfo: [card(1, { flags: 2 }), {}] });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("set_card_flag", { card_ids: [1, 999], flag: "orange" }));
    expect(payload.results[1]).toEqual({ cardId: 999, status: "missing" });
  });

  it("marks unverified when Anki omits flags", async () => {
    const anki = fakeAnki({ setSpecificValueOfCard: writeOk, cardsInfo: [card(1)] });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("set_card_flag", { card_ids: [1], flag: "red" }));
    expect(payload.results[0].status).toBe("unverified");
  });

  it("includes the write error", async () => {
    const anki = fakeAnki({
      setSpecificValueOfCard: () => {
        throw ankiError("card was not found");
      },
      cardsInfo: [{}],
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("set_card_flag", { card_ids: [1], flag: "red" }));
    expect(payload.results[0].error).toBe("card was not found");
  });

  it("rejects empty ids and unknown flags", async () => {
    const anki = fakeAnki();
    const { text, call } = await connectServer(anki);
    expect((await text("set_card_flag", { card_ids: [], flag: "red" })).startsWith("SYSTEM_ERROR:")).toBe(true);
    // The enum is checked by the schema, as FastMCP does.
    expect((await call("set_card_flag", { card_ids: [1], flag: "magenta" })).isError).toBe(true);
    expect(subWrites(anki)).toHaveLength(0);
  });
});

describe("flags in inspect_cards", () => {
  it("state includes the flag name", async () => {
    const anki = fakeAnki({ cardsInfo: [card(1, { flags: 1, queue: 2, type: 2 })], areSuspended: [false] });
    const { text } = await connectServer(anki);
    const c = JSON.parse(await text("inspect_cards", { card_ids: [1], properties: ["state"] })).cards[0];
    expect(c.flag).toBe("red");
  });

  it("omits flag when Anki does not report it", async () => {
    const anki = fakeAnki({ cardsInfo: [card(1, { queue: 2, type: 2 })], areSuspended: [false] });
    const { text } = await connectServer(anki);
    const c = JSON.parse(await text("inspect_cards", { card_ids: [1], properties: ["state"] })).cards[0];
    expect(c).not.toHaveProperty("flag");
  });
});

describe("copy_scheduling", () => {
  const SOURCE = card(100, { interval: 34, factor: 2300, reps: 12 });
  const copied = (cid: number) => card(cid, { interval: 34, factor: 2300, type: 2 });

  /** cardsInfo answers its queued replies in order, like side_effect. */
  function queue(...replies: Row[][]) {
    const rest = [...replies];
    return () => {
      const next = rest.shift();
      if (next === undefined) throw new Error("unexpected extra cardsInfo call");
      return next;
    };
  }

  it("sets due, then ivl and factor as ints", async () => {
    const anki = fakeAnki({
      cardsInfo: queue([SOURCE], [card(1), card(2)], [copied(1), copied(2)]),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const raw = await text("copy_scheduling", { target_card_ids: [1, 2], source_card_id: 100 });
    const payload = JSON.parse(raw);
    expect(anki.callsOf("setDueDate")[0].params).toEqual({ cards: [1, 2], days: "0-6" });
    const writes = subWrites(anki);
    expect(writes).toEqual([
      { card: 1, keys: ["ivl", "factor"], newValues: [34, 2300], warning_check: true },
      { card: 2, keys: ["ivl", "factor"], newValues: [34, 2300], warning_check: true },
    ]);
    expect(payload.copied).toBe(2);
    expect(payload.source).toEqual({ cardId: 100, interval: 34, factor: 2300 });
    expect(raw.startsWith('{"source": {"cardId": 100, "interval": 34, "factor": 2300}, "copied": 2, "mismatch": 0')).toBe(
      true,
    );
  });

  it("reports mismatch on a silent no-op", async () => {
    const anki = fakeAnki({
      cardsInfo: queue([SOURCE], [card(1)], [card(1, { interval: 3, factor: 2500 })]),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 }));
    const result = payload.results[0];
    expect(result.status).toBe("mismatch");
    expect(result.expected).toEqual({ interval: 34, factor: 2300, review_card: true });
    expect(result.actual).toEqual({ interval: 3, factor: 2500, review_card: false });
    expect(payload.copied).toBe(0);
  });

  it("from a note uses the longest-interval card", async () => {
    const anki = fakeAnki({
      findCards: [100, 101],
      cardsInfo: queue(
        [card(101, { interval: 5, factor: 2500, reps: 3 }), SOURCE],
        [card(1)],
        [copied(1)],
      ),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("copy_scheduling", { target_card_ids: [1], source_note_id: 1000 }));
    expect(anki.callsOf("findCards")[0].params).toEqual({ query: "nid:1000" });
    expect(payload.source.cardId).toBe(100);
  });

  it("refuses an unreviewed source", async () => {
    const anki = fakeAnki({ cardsInfo: [card(100)], setDueDate: true });
    const { text } = await connectServer(anki);
    const result = await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 });
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result).toContain("never been reviewed");
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
  });

  it("protects targets with history", async () => {
    const anki = fakeAnki({ cardsInfo: queue([SOURCE], [card(1), card(2, { reps: 8 })]), setDueDate: true });
    const { text } = await connectServer(anki);
    const result = await text("copy_scheduling", { target_card_ids: [1, 2], source_card_id: 100 });
    expect(result).toBe(
      "SYSTEM_ERROR: Target cards [2] already have reviews. " +
        "Check the IDs; pass overwrite_history=True to replace them.",
    );
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
    expect(subWrites(anki)).toHaveLength(0);
  });

  it("overwrites history when asked", async () => {
    const anki = fakeAnki({
      cardsInfo: queue([SOURCE], [card(2, { reps: 8 })], [copied(2)]),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(
      await text("copy_scheduling", { target_card_ids: [2], source_card_id: 100, overwrite_history: true }),
    );
    expect(payload.copied).toBe(1);
  });

  it("validates arguments", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    const results = [
      await text("copy_scheduling", { target_card_ids: [1], source_card_id: 1, source_note_id: 2 }),
      await text("copy_scheduling", { target_card_ids: [1] }),
      await text("copy_scheduling", { target_card_ids: [], source_card_id: 1 }),
      await text("copy_scheduling", { target_card_ids: [100], source_card_id: 100 }),
    ];
    for (const r of results) expect(r.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(results[0]).toBe("SYSTEM_ERROR: Provide exactly one of `source_card_id` or `source_note_id`.");
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
  });

  it("reports missing targets", async () => {
    const anki = fakeAnki({ cardsInfo: queue([SOURCE], [card(1), {}]), setDueDate: true });
    const { text } = await connectServer(anki);
    const result = await text("copy_scheduling", { target_card_ids: [1, 999], source_card_id: 100 });
    expect(result).toBe("SYSTEM_ERROR: Target cards not found: [999].");
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
  });

  it("flags targets that stayed new (setDueDate ignored)", async () => {
    const anki = fakeAnki({
      cardsInfo: queue([SOURCE], [card(1, { type: 0 })], [card(1, { interval: 34, factor: 2300, type: 0 })]),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 }));
    expect(payload.results[0].status).toBe("mismatch");
    expect(payload.results[0].actual.review_card).toBe(false);
  });

  it("reports per card when the value write fails as a whole", async () => {
    const anki = fakeAnki({
      cardsInfo: queue([SOURCE], [card(1)], [card(1, { interval: 2, factor: 2500, type: 2 })]),
      setDueDate: true,
      multi: () => {
        throw ankiError("multi failed");
      },
    });
    const { text } = await connectServer(anki);
    const payload = JSON.parse(await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 }));
    const result = payload.results[0];
    expect(result.status).toBe("mismatch");
    expect(result.error).toContain("multi failed");
    expect(result.error.startsWith("interval/ease write failed: ")).toBe(true);
  });

  it("rejects a note source that is also a target", async () => {
    const anki = fakeAnki({
      findCards: [100],
      cardsInfo: queue([SOURCE], [SOURCE], [SOURCE]),
      setDueDate: true,
      setSpecificValueOfCard: writeOk,
    });
    const { text } = await connectServer(anki);
    const result = await text("copy_scheduling", {
      target_card_ids: [100],
      source_note_id: 1000,
      overwrite_history: true,
    });
    expect(result.startsWith("SYSTEM_ERROR:")).toBe(true);
    expect(result).toContain("target");
    expect(anki.callsOf("setDueDate")).toHaveLength(0);
  });
});
