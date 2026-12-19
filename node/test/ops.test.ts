/** Tests for src/tools/ops.ts, src/zone.ts and the ANKI_ONLY filter. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSyncCooldown } from "../src/tools/collection.js";
import { summariseActivity } from "../src/tools/ops.js";
import { ankiDay, ankiDayStartMs, isoIn } from "../src/zone.js";
import { connectServer, fakeAnki } from "./helpers.js";

beforeEach(() => resetSyncCooldown());
afterEach(() => vi.unstubAllEnvs());

const MIN = 60_000;
// [id_ms, cid, usn, ease, ivl, lastIvl, factor, time_ms, type]
const rev = (id: number, ease = 3, time = 5000) => [id, 1, -1, ease, 1, 0, 2500, time, 1];

describe("zone", () => {
  it("formats an instant in a zone with its offset", () => {
    const t = Date.UTC(2026, 11, 20, 0, 15, 0); // 20 Dec 00:15 UTC
    expect(isoIn(t, "Australia/Melbourne")).toBe("2026-12-20T11:15:00+11:00");
    expect(isoIn(t, "Europe/London")).toBe("2026-12-20T00:15:00+00:00");
  });

  it("starts Anki's day at the rollover hour, in the zone", () => {
    // 20 Dec 09:00 Melbourne is after 04:00, so the day began 20 Dec 04:00 Melbourne.
    const now = Date.UTC(2026, 11, 19, 22, 0, 0); // 09:00 Melbourne on the 20th
    expect(isoIn(ankiDayStartMs(now, "Australia/Melbourne", 4), "Australia/Melbourne")).toBe(
      "2026-12-20T04:00:00+11:00",
    );
    // 02:00 Melbourne on the 20th is before rollover: still the 19th's day.
    const early = Date.UTC(2026, 11, 19, 15, 0, 0);
    expect(isoIn(ankiDayStartMs(early, "Australia/Melbourne", 4), "Australia/Melbourne")).toBe(
      "2026-12-19T04:00:00+11:00",
    );
    expect(ankiDay(early, "Australia/Melbourne", 4)).toBe("2026-12-19");
  });
});

describe("summariseActivity", () => {
  const tz = "Europe/London";
  const dayStart = Date.UTC(2026, 11, 20, 4, 0, 0);

  it("finds the last session by the 10-minute gap rule", () => {
    const t0 = dayStart + 3 * 3_600_000;
    const rows = [rev(t0), rev(t0 + MIN), rev(t0 + 2 * MIN), rev(t0 + 60 * MIN), rev(t0 + 61 * MIN)];
    const out = summariseActivity(rows, dayStart, tz);
    expect(out.reviewed_today).toBe(5);
    expect(out.last_session?.reviews).toBe(2);
    expect(out.last_session?.minutes).toBe(0.2);
  });

  it("ignores manual reschedules (ease 0) and de-duplicates by id", () => {
    const t0 = dayStart + MIN;
    const out = summariseActivity([rev(t0), rev(t0), rev(t0 + MIN, 0)], dayStart, tz);
    expect(out.reviewed_today).toBe(1);
  });

  it("does not count yesterday's reviews as today's", () => {
    const out = summariseActivity([rev(dayStart - MIN)], dayStart, tz);
    expect(out.reviewed_today).toBe(0);
    expect(out.last_session?.reviews).toBe(1);
  });

  it("is empty with no reviews", () => {
    expect(summariseActivity([], dayStart, tz)).toEqual({
      reviewed_today: 0,
      minutes_today: 0,
      last_review_at: null,
      last_session: null,
    });
  });
});

describe("anki_status and the shared state file", () => {
  it("reports the last sync and review activity without syncing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anki-"));
    const file = join(dir, "sync.json");
    writeFileSync(file, JSON.stringify({ at: Math.floor(Date.now() / 1000) - 600, by: "timer" }));
    vi.stubEnv("ANKI_STATE_FILE", file);
    vi.stubEnv("ANKI_ZONE_FILE", join(dir, "none"));
    vi.stubEnv("TZ", "Europe/London");
    const now = Date.now();
    const anki = fakeAnki({ deckNames: ["A"], cardReviews: [rev(now - 3 * MIN, 3, 6000), rev(now - 2 * MIN, 3, 6000)] });
    const { text } = await connectServer(anki);
    const out = JSON.parse(await text("anki_status"));
    expect(out.synced_by).toBe("timer");
    expect(out.synced_minutes_ago).toBeCloseTo(10, 0);
    expect(out.last_session.reviews).toBe(2);
    expect(anki.callsOf("sync")).toHaveLength(0);
  });

  it("a timer sync counts toward the cooldown, and the sync tool records itself", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anki-"));
    const file = join(dir, "sync.json");
    writeFileSync(file, JSON.stringify({ at: Math.floor(Date.now() / 1000) - 10, by: "timer" }));
    vi.stubEnv("ANKI_STATE_FILE", file);
    vi.stubEnv("ANKI_SYNC_COOLDOWN", "300");
    const anki = fakeAnki({ sync: null, deckNames: [], cardReviews: [] });
    const { text } = await connectServer(anki);
    expect(JSON.parse(await text("sync")).sync).toBe("skipped: synced moments ago");
    expect(anki.callsOf("sync")).toHaveLength(0);

    writeFileSync(file, JSON.stringify({ at: Math.floor(Date.now() / 1000) - 3600, by: "timer" }));
    expect(JSON.parse(await text("sync")).sync).toBe("done");
    expect(JSON.parse(readFileSync(file, "utf8")).by).toBe("sync tool");
  });

  it("works with no state file", async () => {
    const { text } = await connectServer(fakeAnki({ deckNames: [], cardReviews: [] }));
    expect(JSON.parse(await text("anki_status")).last_synced_at).toBeNull();
  });
});

describe("ANKI_ONLY", () => {
  it("keeps only the named tools", async () => {
    vi.stubEnv("ANKI_ONLY", "num_cards_due_today,due_load");
    vi.stubEnv("ANKI_DUE_LOAD", "1");
    const { client } = await connectServer(fakeAnki());
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["due_load", "num_cards_due_today"]);
  });
});

describe("optional tools", () => {
  it("rebuild_yield_decks and due_load exist only when enabled", async () => {
    const plain = await connectServer(fakeAnki());
    const plainNames = (await plain.client.listTools()).tools.map((t) => t.name);
    expect(plainNames).toContain("anki_status");
    expect(plainNames).not.toContain("rebuild_yield_decks");
    expect(plainNames).not.toContain("due_load");

    vi.stubEnv("ANKI_REBUILD_DIR", mkdtempSync(join(tmpdir(), "rb-")));
    vi.stubEnv("ANKI_DUE_LOAD", "1");
    const full = await connectServer(fakeAnki());
    const names = (await full.client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("rebuild_yield_decks");
    expect(names).toContain("due_load");
  });
});
