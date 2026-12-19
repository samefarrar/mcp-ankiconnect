/**
 * Collection tools: port of collection_tools.py.
 * Tools: add_notes, delete_notes, list_tags, create_deck, sync,
 * get_review_stats, find_struggling_cards, retrieve_media_file,
 * get_gui_context.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";

import { ADDITIVE, DESTRUCTIVE, EDIT, NETWORK, READ_ONLY } from "../annotations.js";
import type { AnkiConnectClient, AnkiRow } from "../client.js";
import { ankiDayRolloverHour, MAX_BATCH_NOTES, MAX_STRUGGLING_SCAN } from "../config.js";
import { ValueError } from "../exceptions.js";
import {
  buildNotePayload,
  cardHeader,
  deckClause,
  ease,
  formatNoteClean,
  frontPreview,
} from "../format.js";
import { pyFloatParse, pyStrip } from "../pyfmt.js";
import { pyFloat, pyJsonDumps } from "../pyjson.js";
import { defineTool, optional, type ToolContext } from "../tool.js";
import { readLastSync, statusJson, writeLastSync } from "./ops.js";

const DESCRIPTIONS = {
  add_notes:
    "Add up to 100 notes in one call. Prefer this over repeated `add_note`.\n\n    Get the user's approval for the cards first, and look at `get_examples` so\n    the new cards match their style. Field content gets the same conversions\n    as `add_note`: `<math>` becomes MathJax, and backticks become `<code>`.\n\n    Every note is added or rejected on its own, for example as a duplicate,\n    so one bad card never sinks the batch.\n\n    Args:\n        notes: List of {deckName, modelName, fields, tags?, picture?}.\n\n    Returns:\n        JSON with counts and per-index results. Each result has status\n        \"added\" with a noteId, or \"failed\" with a reason.\n    ",
  delete_notes:
    "Permanently delete notes and every card generated from them.\n\n    This cannot be undone through this server. Only set `confirm=True` after\n    the user has explicitly approved deleting these specific notes. To hide a\n    card temporarily, use `set_suspended` instead.\n\n    Args:\n        note_ids: Note IDs (not card IDs) to delete.\n        confirm: Must be True; guards against accidental deletion.\n    ",
  list_tags:
    "List the tags in the collection, so new cards reuse existing names.\n\n    Args:\n        contains: Optional case-insensitive substring filter\n            (for example \"spanish\").\n    ",
  create_deck:
    "Create a deck, or a nested deck such as \"Spanish::Verbs\".\n\n    If the deck already exists, nothing changes and the call still succeeds.\n\n    Args:\n        deck: Full deck name; use \"::\" to separate subdecks.\n    ",
  sync:
    "Sync the collection with AnkiWeb, then report what he has been doing.\n\n    Call this before answering anything about Anki, reviews, his study today or\n    how long he has been at it, so cards reviewed on other devices are\n    included. Returns JSON: when it last synced and by what, reviews and\n    minutes today, and his latest review session (start, end, count, minutes).\n    A sync under ANKI_SYNC_COOLDOWN seconds ago (by anything) is skipped.\n    The user must be logged in to AnkiWeb in Anki.\n    ",
  get_review_stats:
    "Summarise recent review activity.\n\n    Returns today's count, the total and average over the window, the number\n    of active days, the current streak and a daily series. Use it to discuss\n    progress or consistency.\n\n    Args:\n        days: Size of the window in days, counting back from today\n            (default 14).\n    ",
  find_struggling_cards:
    "Find the cards the user keeps forgetting (leeches and near-leeches).\n\n    Cards are ranked by lapses, most first, then by ease, lowest first.\n    Suspended cards are excluded. Good next steps are to rewrite a card with\n    `update_note_fields`, split it into simpler cards, or add mnemonics.\n    `inspect_cards` gives the full review history.\n\n    Args:\n        deck: Optional deck to restrict to (includes subdecks).\n        min_lapses: Minimum number of times forgotten (default 3).\n        limit: Maximum number of cards to return (default 10).\n    ",
  retrieve_media_file:
    "Fetch a file from Anki's media folder. Images come back as images.\n\n    Use this to look at an image on a card, for example `[image: x.png]` in\n    `search_notes` output. Non-image files are only described.\n\n    Args:\n        filename: Media filename as referenced in the card (for example\n            \"diagram.png\").\n    ",
  get_gui_context:
    "See what the user has open in Anki right now.\n\n    Returns the card shown in the reviewer, if any, and the note IDs selected\n    in the Browse window, if any. Use this when the user says things like\n    \"fix this card\" or \"tag the ones I've selected\".\n    ",
} as const;

// --- Types and small helpers ---

const IMAGE_FORMATS: Record<string, string> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  gif: "gif",
  webp: "webp",
}; // No SVG: model APIs reject image/svg+xml image blocks.

/** One note for `add_notes`. Same shape as `add_note`'s arguments. */
export const NoteSpec = z.object({
  deckName: z.string(),
  modelName: z.string(),
  fields: z.record(z.string(), z.string()),
  tags: z.array(z.string()).optional(),
  picture: z.array(z.record(z.string(), z.any())).optional(),
});
export type NoteSpecType = z.infer<typeof NoteSpec>;

/** Python's repr of a list of strings, for error text: ['a', 'b']. */
function pyStrList(items: string[]): string {
  return `[${items.map((s) => `'${s}'`).join(", ")}]`;
}

/** Python truthiness of a note value (empty string, empty dict are falsy). */
function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** Return an error naming the first malformed note, else null. */
export function missingNoteKeys(notes: NoteSpecType[]): string | null {
  for (const [i, note] of notes.entries()) {
    const missing = ["deckName", "modelName", "fields"].filter(
      (k) => !truthy((note as Record<string, unknown>)[k]),
    );
    if (missing.length > 0) return `note at index ${i} is missing ${pyStrList(missing)}`;
  }
  return null;
}

// --- Dates (YYYY-MM-DD strings; day arithmetic in UTC so DST cannot bite) ---

const DAY_MS = 86_400_000;

function dayNumber(iso: string): number {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new ValueError(`Invalid isoformat string: '${iso}'`);
  return Math.round(ms / DAY_MS);
}

function isoOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Python `round(x, 1)`: correctly rounded, exact ties go to even. */
function round1(x: number): number {
  const isTie = Number.isInteger(x * 4) && !Number.isInteger(x * 2);
  if (!isTie) return Number(x.toFixed(1));
  const down = Math.floor(x * 10);
  return (down % 2 === 0 ? down : down + 1) / 10;
}

/**
 * Count consecutive review days, ending today or yesterday.
 *
 * Why yesterday counts: an unreviewed today does not break the streak until
 * the day is over.
 */
export function streak(active: Set<number>, today: number): number {
  let day = active.has(today) ? today : today - 1;
  let count = 0;
  while (active.has(day)) {
    count += 1;
    day -= 1;
  }
  return count;
}

/**
 * Anki's notion of today: the local date, shifted back by the rollover.
 *
 * Why: getNumCardsReviewedByDay buckets by Anki day, so at 1am with a 4am
 * rollover the reviews just done belong to yesterday's calendar date.
 * Local fields, not toISOString(), which is UTC.
 */
export function ankiToday(now: Date, rolloverHour: number): string {
  const d = new Date(now.getTime() - rolloverHour * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Turn getNumCardsReviewedByDay rows into a compact summary.
 * `today` is passed in, not read from the clock, so tests are deterministic.
 */
export function summariseReviewDays(
  rows: [string, number][],
  today: string,
  days: number,
): Map<string, unknown> {
  const counts = new Map<number, number>();
  for (const [d, n] of rows) {
    if (Math.trunc(Number(n)) > 0) counts.set(dayNumber(d), Math.trunc(Number(n)));
  }
  const todayN = dayNumber(today);
  const start = todayN - (days - 1);
  const window = [...counts.entries()]
    .filter(([d]) => d >= start && d <= todayN)
    .sort((a, b) => a[0] - b[0]);
  const total = window.reduce((sum, [, n]) => sum + n, 0);
  return new Map<string, unknown>([
    ["window_days", days],
    ["reviewed_today", counts.get(todayN) ?? 0],
    ["total_in_window", total],
    ["average_per_day", pyFloat(round1(total / days))],
    ["active_days", window.length],
    ["current_streak_days", streak(new Set(counts.keys()), todayN)],
    ["daily", window.map(
        ([d, n]) => new Map<string, unknown>([["date", isoOfDay(d)], ["reviews", n]]),
      )],
  ]);
}

// --- find_struggling_cards helpers ---

function strugglingEntry(card: AnkiRow): Map<string, unknown> {
  return new Map<string, unknown>([
    ...Object.entries(cardHeader(card)),
    ["lapses", card.lapses ?? 0],
    ["ease", pyFloat(ease(card))],
    ["interval", card.interval ?? null],
    ["preview", frontPreview(card)],
  ]);
}

function strugglingQuery(minLapses: number, deck: string | null | undefined): string {
  const query = `prop:lapses>=${minLapses} -is:suspended`;
  return deck ? `${query} ${deckClause(deck)}` : query;
}

/**
 * Return [total matches, card IDs to rank]. The IDs are everything matching,
 * or only the worst cards if too many.
 *
 * Why escalate: findCards cannot sort, so truncating a huge match to the
 * first N IDs would rank an arbitrary subset. Raising the lapse threshold
 * instead keeps exactly the cards that could make the top of the list.
 */
export async function scanIds(
  anki: AnkiConnectClient,
  minLapses: number,
  deck: string | null | undefined,
  limit: number,
): Promise<[number, number[]]> {
  let ids = await anki.findCards(strugglingQuery(minLapses, deck));
  const total = ids.length;
  let threshold = minLapses;
  while (ids.length > MAX_STRUGGLING_SCAN) {
    threshold += 1;
    const narrower = await anki.findCards(strugglingQuery(threshold, deck));
    if (narrower.length < limit) {
      // Too few at the next lapse count: keep those worst cards first, then
      // fill with ties at the current count (equal lapses).
      const worst = new Set(narrower);
      ids = [...narrower, ...ids.filter((i) => !worst.has(i))];
      break;
    }
    ids = narrower;
  }
  return [total, ids.slice(0, MAX_STRUGGLING_SCAN)];
}

// --- Media helpers ---

/** Python `PurePosixPath(filename).suffix.lstrip(".").lower()`. */
function fileExtension(filename: string): string {
  const name = filename.replace(/\/+$/, "").split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).replace(/^\.+/, "").toLowerCase();
}

/**
 * Decode base64 like Python's non-strict b64decode: characters outside the
 * alphabet are skipped; bad padding raises. Returns the error text instead.
 */
function decodeBase64(encoded: string): Buffer | string {
  const data = encoded.replace(/[^A-Za-z0-9+/=]/g, "");
  const body = data.replace(/=+$/, "");
  if (body.length % 4 === 1) {
    return (
      `Invalid base64-encoded string: number of data characters (${body.length}) ` +
      "cannot be 1 more than a multiple of 4"
    );
  }
  const padding = data.length - body.length;
  if (body.length % 4 !== 0 && padding < 4 - (body.length % 4)) return "Incorrect padding";
  return Buffer.from(body, "base64");
}

// --- GUI context ---

function formatGuiCard(card: AnkiRow): Map<string, unknown> {
  const clean = formatNoteClean(card);
  return new Map<string, unknown>([
    ...Object.entries(cardHeader(card)),
    ["modelName", clean.modelName],
    ["fields", clean.fields],
  ]);
}

// --- Sync cooldown (per process; ANKI_SYNC_COOLDOWN seconds, 0 = always) ---

let lastSync = Number.NEGATIVE_INFINITY;

/** Tests only: Python's tests set the module's `_last_sync`. */
export function resetSyncCooldown(): void {
  lastSync = Number.NEGATIVE_INFINITY;
}

function monotonicSeconds(): number {
  return performance.now() / 1000;
}

/** Python's float(): 'inf', 'nan' and '1_0' parse; junk raises ValueError. */
function syncCooldown(): number {
  return pyFloatParse(process.env.ANKI_SYNC_COOLDOWN ?? "0");
}

// --- Registration ---

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(
    ctx,
    "add_notes",
    {
      description: DESCRIPTIONS.add_notes,
      annotations: ADDITIVE,
      inputSchema: { notes: z.array(NoteSpec) },
    },
    async ({ notes }) => {
      if (notes.length === 0) return "SYSTEM_ERROR: `notes` must contain at least one note.";
      if (notes.length > MAX_BATCH_NOTES) {
        return (
          `SYSTEM_ERROR: At most ${MAX_BATCH_NOTES} notes per call ` +
          `(got ${notes.length}). Split the batch.`
        );
      }
      const malformed = missingNoteKeys(notes);
      if (malformed !== null) return `SYSTEM_ERROR: Invalid batch: ${malformed}.`;

      const payloads = notes.map((n) =>
        buildNotePayload(n.deckName, n.modelName, n.fields, n.tags, n.picture),
      );
      const outcomes = await ctx.anki().addNotesEach(payloads);

      const results = outcomes.map(([noteId, error], index) =>
        noteId
          ? new Map<string, unknown>([["index", index], ["status", "added"], ["noteId", noteId]])
          : new Map<string, unknown>([
              ["index", index],
              ["status", "failed"],
              ["reason", error || "rejected by Anki"],
            ]),
      );
      const count = (s: string) => results.filter((r) => r.get("status") === s).length;
      const payload = new Map<string, unknown>([
        ["added", count("added")],
        ["failed", count("failed")],
        ["results", results],
      ]);
      return pyJsonDumps(payload, { ensureAscii: false });
    },
  );

  defineTool(
    ctx,
    "delete_notes",
    {
      description: DESCRIPTIONS.delete_notes,
      annotations: DESTRUCTIVE,
      inputSchema: { note_ids: z.array(z.number().int()), confirm: z.boolean().default(false) },
    },
    async ({ note_ids, confirm }) => {
      if (note_ids.length === 0) return "SYSTEM_ERROR: `note_ids` must not be empty.";
      if (!confirm) {
        return (
          "SYSTEM_ERROR: Deletion not performed. Ask the user to approve " +
          `deleting ${note_ids.length} note(s), then call again with confirm=True.`
        );
      }
      await ctx.anki().deleteNotes(note_ids);
      return `Deleted ${note_ids.length} note(s) and all their cards.`;
    },
  );

  defineTool(
    ctx,
    "list_tags",
    {
      description: DESCRIPTIONS.list_tags,
      annotations: READ_ONLY,
      inputSchema: { contains: optional(z.string()) },
    },
    async ({ contains }) => {
      let tags = await ctx.anki().getTags();
      if (contains !== null && contains !== undefined) {
        const needle = contains.toLowerCase();
        tags = tags.filter((t) => t.toLowerCase().includes(needle));
      }
      // `if not tags` in Python: a null reply counts as no tags.
      if (!tags || tags.length === 0) {
        return "No tags found" + (contains ? ` containing '${contains}'.` : ".");
      }
      return `${tags.length} tag(s): ` + [...tags].sort().join(", ");
    },
  );

  defineTool(
    ctx,
    "create_deck",
    {
      description: DESCRIPTIONS.create_deck,
      annotations: EDIT,
      inputSchema: { deck: z.string() },
    },
    async ({ deck }) => {
      const name = pyStrip(deck);
      if (!name) return "SYSTEM_ERROR: `deck` must not be empty.";
      const deckId = await ctx.anki().createDeck(name);
      return `Deck '${name}' is ready (ID ${deckId}).`;
    },
  );

  defineTool(
    ctx,
    "sync",
    { description: DESCRIPTIONS.sync, annotations: NETWORK, inputSchema: {} },
    async () => {
      const cooldown = syncCooldown();
      const last = readLastSync();
      const ago = last ? Date.now() / 1000 - last.at : monotonicSeconds() - lastSync;
      const anki = ctx.anki();
      if (cooldown && ago < cooldown) {
        return statusJson(anki, { sync: "skipped: synced moments ago" });
      }
      await anki.sync();
      lastSync = monotonicSeconds();
      writeLastSync("sync tool");
      return statusJson(anki, { sync: "done" });
    },
  );

  defineTool(
    ctx,
    "get_review_stats",
    {
      description: DESCRIPTIONS.get_review_stats,
      annotations: READ_ONLY,
      inputSchema: { days: z.number().int().default(14) },
    },
    async ({ days }) => {
      if (days < 1) return "SYSTEM_ERROR: `days` must be at least 1.";
      const rows = await ctx.anki().getNumCardsReviewedByDay();
      const today = ankiToday(new Date(), ankiDayRolloverHour());
      return pyJsonDumps(summariseReviewDays(rows, today, days));
    },
  );

  defineTool(
    ctx,
    "find_struggling_cards",
    {
      description: DESCRIPTIONS.find_struggling_cards,
      annotations: READ_ONLY,
      inputSchema: {
        deck: optional(z.string()),
        min_lapses: z.number().int().default(3),
        limit: z.number().int().default(10),
      },
    },
    async (args) => {
      const { deck } = args;
      const minLapses = Math.max(args.min_lapses, 0);
      const limit = Math.max(args.limit, 1);
      const anki = ctx.anki();
      const [total, scan] = await scanIds(anki, minLapses, deck, limit);
      if (!total) {
        const where = deck ? ` in deck '${deck}'` : "";
        return `No struggling cards with ≥${minLapses} lapses${where}.`;
      }
      const cards = await anki.cardsInfo(scan);
      // Array.sort is stable, like Python's sorted().
      const ranked = [...cards].sort(
        (a, b) => (b.lapses ?? 0) - (a.lapses ?? 0) || ease(a) - ease(b),
      );
      const payload = new Map<string, unknown>([
        ["total_matching", total],
        ["cards", ranked.slice(0, limit).map(strugglingEntry)],
      ]);
      return pyJsonDumps(payload, { ensureAscii: false });
    },
  );

  defineTool(
    ctx,
    "retrieve_media_file",
    {
      description: DESCRIPTIONS.retrieve_media_file,
      annotations: READ_ONLY,
      inputSchema: { filename: z.string() },
      structuredOutput: false,
    },
    async ({ filename }) => {
      const encoded = await ctx.anki().retrieveMediaFile(filename);
      if (typeof encoded !== "string" || !encoded) {
        return `SYSTEM_ERROR: Media file '${filename}' not found in Anki's media folder.`;
      }
      const imageFormat = IMAGE_FORMATS[fileExtension(filename)];
      if (imageFormat === undefined) {
        // Size from base64 length: no need to decode a file we won't return.
        const approxBytes = Math.floor((encoded.length * 3) / 4);
        return `'${filename}' exists (~${approxBytes} bytes) but is not an image.`;
      }
      const decoded = decodeBase64(encoded);
      if (typeof decoded === "string") {
        return `SYSTEM_ERROR: Could not decode media file '${filename}': ${decoded}`;
      }
      return {
        type: "image" as const,
        data: decoded.toString("base64"),
        mimeType: `image/${imageFormat}`,
      };
    },
  );

  defineTool(
    ctx,
    "get_gui_context",
    { description: DESCRIPTIONS.get_gui_context, annotations: READ_ONLY, inputSchema: {} },
    async () => {
      // AnkiConnect already reports "nothing open" as null / [] rather than an
      // error, so genuine failures still surface through the wrapper.
      const anki = ctx.anki();
      let card = await anki.guiCurrentCard();
      const selected = await anki.guiSelectedNotes();
      if (card && Object.keys(card).length > 0) {
        // guiCurrentCard omits the note ID, which edit tools need.
        const infos = await anki.cardsInfo([card.cardId]);
        if (infos.length !== 1) {
          throw new ValueError(
            infos.length === 0
              ? "not enough values to unpack (expected 1, got 0)"
              : "too many values to unpack (expected 1)",
          );
        }
        card = { ...card, note: infos[0].note ?? null };
      }
      const hasCard = card !== null && card !== undefined && Object.keys(card).length > 0;
      const hasSelection = Array.isArray(selected) && selected.length > 0;
      const payload = new Map<string, unknown>([
        ["current_review_card", hasCard ? formatGuiCard(card as AnkiRow) : null],
        ["selected_note_ids", selected || []],
      ]);
      if ((card === null || card === undefined) && !hasSelection) {
        payload.set(
          "hint",
          "Nothing open: ask the user to show the card in the reviewer or " +
            "select notes in the Browse window.",
        );
      }
      return pyJsonDumps(payload, { ensureAscii: false });
    },
  );
}
