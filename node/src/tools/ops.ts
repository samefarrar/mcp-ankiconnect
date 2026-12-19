/**
 * Operations tools for Sam's server deployment (not in upstream Python).
 *
 *  - anki_status (always): when Anki last synced with AnkiWeb and what he reviewed recently.
 *  - rebuild_yield_decks (ANKI_REBUILD_DIR set): asks the host to rebuild the yield decks.
 *  - due_load (ANKI_DUE_LOAD=1): expected workload in numbers, for Voyager.
 *
 * The sync record is a file (ANKI_STATE_FILE, {"at": epoch seconds, "by": str}) because the
 * host's timer also syncs, outside this process, and the server restarts.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";

import { EDIT, READ_ONLY } from "../annotations.js";
import type { AnkiConnectClient } from "../client.js";
import { ankiDayRolloverHour } from "../config.js";
import { pyJsonDumps } from "../pyjson.js";
import { defineTool, type ToolContext } from "../tool.js";
import { ankiDay, ankiDayStartMs, isoIn, zoneName } from "../zone.js";

/** A gap this long between reviews ends a session. */
export const SESSION_GAP_MS = 10 * 60 * 1000;

// --- Sync record ---

export interface LastSync {
  at: number; // epoch seconds
  by: string;
}

export function readLastSync(): LastSync | null {
  const path = process.env.ANKI_STATE_FILE;
  if (!path) return null;
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    const at = Number(data.at);
    if (!Number.isFinite(at)) return null;
    return { at, by: String(data.by ?? "?") };
  } catch {
    return null;
  }
}

export function writeLastSync(by: string): void {
  const path = process.env.ANKI_STATE_FILE;
  if (!path) return;
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: Math.floor(Date.now() / 1000), by }));
  renameSync(tmp, path);
}

// --- Review activity ---

export interface Activity {
  reviewed_today: number;
  minutes_today: number;
  last_review_at: string | null;
  last_session: { start: string; end: string; reviews: number; minutes: number } | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Turn review-log rows into today's totals and the latest session. A session is the run of
 * reviews ending at the most recent one with no gap over ten minutes. Manual reschedules
 * (ease 0) are not reviews. Parent and subdeck queries return the same rows, so rows are
 * de-duplicated by id.
 */
export function summariseActivity(rows: number[][], dayStartMs: number, tz: string): Activity {
  const byId = new Map<number, number[]>();
  for (const r of rows) if (Number(r[3]) > 0) byId.set(Number(r[0]), r);
  const revs = [...byId.keys()].sort((a, b) => a - b).map((id) => byId.get(id)!);
  const today = revs.filter((r) => r[0] >= dayStartMs);
  const out: Activity = {
    reviewed_today: today.length,
    minutes_today: round1(today.reduce((n, r) => n + r[7], 0) / 60000),
    last_review_at: null,
    last_session: null,
  };
  if (!revs.length) return out;
  const session = [revs[revs.length - 1]];
  for (let i = revs.length - 2; i >= 0; i--) {
    if (session[0][0] - revs[i][0] > SESSION_GAP_MS) break;
    session.unshift(revs[i]);
  }
  out.last_review_at = isoIn(revs[revs.length - 1][0], tz);
  out.last_session = {
    start: isoIn(session[0][0] - session[0][7], tz),
    end: isoIn(session[session.length - 1][0], tz),
    reviews: session.length,
    minutes: round1(session.reduce((n, r) => n + r[7], 0) / 60000),
  };
  return out;
}

async function activity(anki: AnkiConnectClient, nowMs: number, tz: string): Promise<Activity> {
  const dayStart = ankiDayStartMs(nowMs, tz, ankiDayRolloverHour());
  const since = nowMs - 36 * 3_600_000;
  const rows: number[][] = [];
  for (const deck of await anki.deckNames()) rows.push(...(await anki.cardReviews(deck, since)));
  return summariseActivity(rows, dayStart, tz);
}

/** The JSON both `sync` and `anki_status` return. `extra` goes in after the sync fields. */
export async function statusJson(
  anki: AnkiConnectClient,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const nowMs = Date.now();
  const tz = zoneName();
  const last = readLastSync();
  return pyJsonDumps({
    last_synced_at: last ? isoIn(last.at * 1000, tz) : null,
    synced_minutes_ago: last ? round1((nowMs / 1000 - last.at) / 60) : null,
    synced_by: last ? last.by : null,
    ...extra,
    ...(await activity(anki, nowMs, tz)),
    note:
      "Reviews are as of last_synced_at. Anything done on his phone or Mac since then is not here until `sync` runs.",
  });
}

// --- due_load (Voyager) ---

const DECKS = ["1 High", "2 Medium", "3 Low"];
const DAYS = 14;
const CLIP_MS = 60_000;
const MIN_SAMPLES = 30;

export async function loadNumbers(anki: AnkiConnectClient, daysAhead: number, nowMs = Date.now()) {
  const tz = zoneName();
  const rollover = ankiDayRolloverHour();
  const due = `prop:due<=${daysAhead} -is:suspended`;
  const total = (await anki.findCards(due)).length;
  const byDeck: Record<string, number> = {};
  for (const d of DECKS) byDeck[d] = (await anki.findCards(`"deck:${d}" ${due}`)).length;
  let newCards = 0;
  for (const d of DECKS) newCards += (await anki.findCards(`"deck:${d}" is:new`)).length;
  // A card can come back several times a day, so the pace is time per card per Anki day.
  const since = nowMs - DAYS * 86_400_000;
  const rated = await anki.findCards(`rated:${DAYS}`);
  const reviews = rated.length ? await anki.getReviewsOfCards(rated) : {};
  const perCardDay = new Map<string, number>();
  let n = 0;
  for (const [card, rs] of Object.entries(reviews)) {
    for (const r of rs) {
      if (r.id >= since && r.time > 0) {
        const key = `${card}|${ankiDay(r.id, tz, rollover)}`;
        perCardDay.set(key, (perCardDay.get(key) ?? 0) + Math.min(r.time, CLIP_MS));
        n += 1;
      }
    }
  }
  const ok = n >= MIN_SAMPLES;
  const sum = [...perCardDay.values()].reduce((a, b) => a + b, 0);
  const secCardDay = ok ? Math.round((sum / perCardDay.size / 1000) * 10) / 10 : null;
  const secReview = ok ? Math.round((sum / n / 1000) * 10) / 10 : null;
  const perCard = ok ? Math.round((n / perCardDay.size) * 100) / 100 : null;
  const minutes = ok ? Math.ceil(((total + newCards) * secCardDay!) / 300) * 5 : null;
  return {
    days_ahead: daysAhead,
    due_cards: total,
    due_by_deck: byDeck,
    new_cards: newCards,
    sec_per_card: secCardDay,
    sec_per_review: secReview,
    reviews_per_card: perCard,
    pace_samples: n,
    expected_minutes: minutes,
  };
}

// --- rebuild_yield_decks ---

async function rebuildYieldDecks(postMessage: boolean): Promise<Record<string, unknown>> {
  const dir = process.env.ANKI_REBUILD_DIR ?? "/log/rebuild";
  const waitMs = Number(process.env.ANKI_REBUILD_WAIT ?? "240") * 1000;
  mkdirSync(dir, { recursive: true });
  const req = join(dir, "request.json");
  if (existsSync(req)) {
    return { ok: false, refused: "a rebuild is already queued or running; try again in a minute" };
  }
  const rid = randomBytes(8).toString("hex");
  const tmp = join(dir, `request-${rid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ id: rid, message: postMessage }));
  renameSync(tmp, req);
  const res = join(dir, `result-${rid}.json`);
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (existsSync(res)) {
      const out = JSON.parse(readFileSync(res, "utf8"));
      unlinkSync(res);
      return out;
    }
    await sleep(1000);
  }
  if (existsSync(req)) {
    unlinkSync(req); // never picked up: withdraw it so it doesn't fire later unasked
    return { ok: false, error: "the host did not pick up the request (anki-decks-rebuild.path not running?)" };
  }
  return {
    ok: false,
    error: `no answer in ${Math.round(waitMs / 1000)}s; the rebuild may still finish: check the decks before retrying`,
  };
}

// --- Registration ---

const DESCRIPTIONS = {
  anki_status:
    "When Anki last synced with AnkiWeb, and his recent review activity.\n\n    Read-only and instant: it does not sync. Use it to say how fresh the numbers are; call `sync` first when freshness matters. Same JSON as `sync`.\n    ",
  rebuild_yield_decks:
    "Rebuild today's filtered decks 1 High / 2 Medium / 3 Low from what is due now, keeping the day's new-card pick.\n\n    Use when the decks are wrong or stale (cards moved out, a tag or topic fixed since the morning build). Touches filtered decks only: no review history, scheduling, notes or tags. Reuses today's saved pick of new cards (a new pick is drawn only if today's plan is missing, and the result says so). Syncs AnkiWeb before and after. Refuses while the morning job, another rebuild or a sync is running: try again in a few minutes. Safe to call repeatedly.\n\n    post_message: also post the \"Anki decks ready\" message to Sam (default off: he already had today's).\n    Returns {ok, day, decks: {deck: cards}, new_cards_in_pick, kept_pick, issues} or {ok: false, refused|error}.\n    ",
  due_load:
    "Expected Anki workload, numbers only: cards due by the end of the day `days_ahead` from today (0 today, 1 tomorrow; suspended excluded), the count in each yield deck, new cards in today's yield decks, and the pace over the last 14 days: seconds per card per day including every repeat after a wrong answer or a learning step (sec_per_card), seconds per single review and reviews per card. expected_minutes = (due + new) x sec_per_card, rounded up to 5. Reviews are clipped at 60 s; pace is null under 30 reviews.",
};

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(
    ctx,
    "anki_status",
    { description: DESCRIPTIONS.anki_status, annotations: READ_ONLY, inputSchema: {} },
    async () => statusJson(ctx.anki()),
  );

  if (process.env.ANKI_REBUILD_DIR) {
    defineTool(
      ctx,
      "rebuild_yield_decks",
      {
        description: DESCRIPTIONS.rebuild_yield_decks,
        annotations: { ...EDIT, openWorldHint: true },
        inputSchema: { post_message: z.boolean().default(false) },
      },
      async ({ post_message }) => pyJsonDumps(await rebuildYieldDecks(post_message)),
    );
  }

  if (process.env.ANKI_DUE_LOAD === "1") {
    defineTool(
      ctx,
      "due_load",
      {
        description: DESCRIPTIONS.due_load,
        annotations: READ_ONLY,
        inputSchema: { days_ahead: z.number().int().default(0) },
      },
      async ({ days_ahead }) => pyJsonDumps(await loadNumbers(ctx.anki(), days_ahead)),
    );
  }
}
