/**
 * Inspect/edit tools on existing notes and cards: port of edit_tools.py.
 * Tools: inspect_cards, update_note_fields, update_note_tags, set_suspended,
 * change_deck, reschedule_cards, set_card_flag, copy_scheduling.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";

import { DESTRUCTIVE, EDIT, READ_ONLY } from "../annotations.js";
import type { AnkiConnectClient, AnkiRow } from "../client.js";
import { RuntimeError, ValueError } from "../exceptions.js";
import { ease, formatNoteClean, processFieldContent } from "../format.js";
import { pyFloat, pyJsonDumps } from "../pyjson.js";
import { defineTool, optional, type ToolContext } from "../tool.js";

// --- Helpers ---

const QUEUE_LABELS: Record<number, string> = {
  0: "new",
  1: "learn",
  2: "review",
  3: "day_learn",
  [-1]: "suspended",
  [-2]: "buried_sched",
  [-3]: "buried_user",
};

const EASE_LABELS: Record<number, string> = { 1: "again", 2: "hard", 3: "good", 4: "easy" };

// Anki's own flag numbering. Names, because people think in colours; the
// `flag:N` search uses the numbers.
const FLAG_NAMES_IN_ORDER = [
  "none",
  "red",
  "orange",
  "green",
  "blue",
  "pink",
  "turquoise",
  "purple",
] as const;
const FlagName = z.enum(FLAG_NAMES_IN_ORDER);
const FLAG_NUMBERS: Record<string, number> = Object.fromEntries(
  FLAG_NAMES_IN_ORDER.map((name, n) => [name, n]),
);

// Property categories for `inspect_cards`. The default omits anything that
// would force an extra round trip (`fields`, `history`) or whose
// interpretation is queue-dependent and therefore noisy by default
// (`timestamps`). The agent opts in to those explicitly.
const INSPECT_DEFAULT_PROPERTIES = ["identity", "state", "scheduling"];
const INSPECT_ALL_PROPERTIES = [
  "identity",
  "state",
  "scheduling",
  "timestamps",
  "history",
  "fields",
];
const INSPECT_VALID_PROPERTIES = new Set([...INSPECT_ALL_PROPERTIES, "all"]);

function flagName(flags: unknown): string {
  return FLAG_NAMES_IN_ORDER[flags as number] ?? "unknown";
}

export function queueLabel(queue: number): string {
  return QUEUE_LABELS[queue] ?? "unknown";
}

/** Python's repr() of a str: single quotes unless the text holds only ' . */
function pyStrRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  const body = s
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")
    .replaceAll(quote, `\\${quote}`);
  return `${quote}${body}${quote}`;
}

/** Python's repr() of a list of str, as an f-string prints it. */
function pyStrListRepr(items: string[]): string {
  return `[${items.map(pyStrRepr).join(", ")}]`;
}

/** Python's repr() of a list of ints. */
function pyIntListRepr(items: number[]): string {
  return `[${items.join(", ")}]`;
}

/** Python's `datetime.fromtimestamp(ms / 1000, tz=UTC).isoformat()`. */
function isoUtc(seconds: number): string {
  // Whole microseconds, as Python rounds; avoids float drift in the fraction.
  const totalMicro = Math.round(seconds * 1_000_000);
  const wholeSeconds = Math.floor(totalMicro / 1_000_000);
  const micro = totalMicro - wholeSeconds * 1_000_000;
  const base = new Date(wholeSeconds * 1000).toISOString().slice(0, 19);
  const fraction = micro === 0 ? "" : `.${String(micro).padStart(6, "0")}`;
  return `${base}${fraction}+00:00`;
}

export function formatReviewEntry(entry: AnkiRow): Record<string, unknown> {
  const tsMs: number = entry.id ?? 0;
  return {
    reviewed_at_iso: isoUtc(tsMs / 1000),
    ease: EASE_LABELS[entry.ease ?? 0] ?? "unknown",
    interval_days: entry.ivl ?? 0,
    time_taken_ms: entry.time ?? 0,
  };
}

/** Python truthiness of a cardsInfo row: AnkiConnect returns {} for a missing card. */
function present(card: AnkiRow | null | undefined): card is AnkiRow {
  return card !== null && card !== undefined && Object.keys(card).length > 0;
}

/** Index cardsInfo rows by cardId; AnkiConnect returns {} for missing cards. */
function byId(cardsInfo: AnkiRow[]): Map<number, AnkiRow> {
  const out = new Map<number, AnkiRow>();
  for (const c of cardsInfo) {
    if (c?.cardId !== null && c?.cardId !== undefined) out.set(c.cardId, c);
  }
  return out;
}

// --- inspect_cards ---

function resolveProperties(
  properties: string[] | null | undefined,
  includeHistory: boolean,
): Set<string> | string {
  let resolved: Set<string>;
  if (properties === null || properties === undefined) {
    resolved = new Set(INSPECT_DEFAULT_PROPERTIES);
  } else {
    const unknown = properties.filter((p) => !INSPECT_VALID_PROPERTIES.has(p));
    if (unknown.length > 0) {
      return (
        "SYSTEM_ERROR: Unknown property categories: " +
        `${pyStrListRepr(unknown)}. Valid options: ` +
        `${pyStrListRepr([...INSPECT_VALID_PROPERTIES].sort())}.`
      );
    }
    resolved = new Set(properties.includes("all") ? INSPECT_ALL_PROPERTIES : properties);
  }
  if (includeHistory) {
    // Match the legacy shape: the old `include_history=True` populated both
    // the review log AND `last_review_iso`, so the alias pulls in
    // `timestamps` too.
    resolved.add("history");
    resolved.add("timestamps");
  }
  return resolved;
}

async function fieldsByNote(
  anki: AnkiConnectClient,
  cardsInfo: AnkiRow[],
): Promise<Map<number, Map<string, string>>> {
  const lookup = new Map<number, Map<string, string>>();
  const nids = [
    ...new Set(cardsInfo.map((c) => c.note).filter((n) => n !== null && n !== undefined)),
  ];
  if (nids.length === 0) return lookup;
  for (const note of await anki.notesInfo(nids)) {
    const nid = note.noteId;
    if (nid !== null && nid !== undefined) lookup.set(nid, formatNoteClean(note).fields);
  }
  return lookup;
}

function inspectEntry(
  card: AnkiRow,
  suspended: boolean | null | undefined,
  props: Set<string>,
  reviews: Record<string, AnkiRow[]>,
  fieldLookup: Map<number, Map<string, string>>,
): Record<string, unknown> {
  const cid = card.cardId;
  const entry: Record<string, unknown> = {};

  if (props.has("identity")) {
    entry.cardId = cid ?? null;
    entry.noteId = card.note ?? null;
    entry.deck = card.deckName ?? null;
    entry.modelName = card.modelName ?? null;
  }
  if (props.has("state")) {
    entry.suspended = suspended !== null && suspended !== undefined ? Boolean(suspended) : null;
    entry.queue = card.queue ?? null;
    entry.queue_label = queueLabel(card.queue ?? 0);
    entry.type = card.type ?? null;
    if ("flags" in card) entry.flag = flagName(card.flags); // absent on older AnkiConnect
  }
  if (props.has("scheduling")) {
    entry.ease = pyFloat(ease(card));
    entry.interval = card.interval ?? null;
    entry.reps = card.reps ?? null;
    entry.lapses = card.lapses ?? null;
    entry.raw_due = card.due ?? null;
  }
  if (props.has("timestamps")) {
    entry.modified_iso = card.mod ? isoUtc(card.mod) : null;
  }
  if (props.has("history")) {
    const formatted = (reviews[String(cid)] ?? []).map(formatReviewEntry);
    entry.reviews = formatted;
    if (props.has("timestamps")) {
      entry.last_review_iso = formatted.length > 0 ? formatted[formatted.length - 1].reviewed_at_iso : null;
    }
  }
  if (props.has("fields")) {
    const nid = card.note;
    entry.fields = nid !== null && nid !== undefined ? (fieldLookup.get(nid) ?? {}) : {};
  }
  return entry;
}

// --- Flags and scheduling transfer ---
// Both write through setSpecificValueOfCard, which can report success and
// change nothing. So each tool re-reads the cards and reports per card what
// Anki now holds; a write counts only once it is seen.

function flagResult(
  cid: number,
  card: AnkiRow | undefined,
  want: number,
  error: string | null,
): Record<string, unknown> {
  let result: Record<string, unknown>;
  if (!present(card)) result = { cardId: cid, status: "missing" };
  else if (!("flags" in card)) result = { cardId: cid, status: "unverified" };
  else if (card.flags === want) result = { cardId: cid, status: "set" };
  else result = { cardId: cid, status: "unchanged", current_flag: flagName(card.flags) };
  if (error !== null) result.error = error;
  return result;
}

/**
 * The card to copy from; for a note, its longest-interval card.
 *
 * Why longest interval: it is the note's most mature card, which is the rule
 * the sched_transfer script uses for redesigned notes.
 */
async function resolveSource(
  anki: AnkiConnectClient,
  sourceCardId: number | null | undefined,
  sourceNoteId: number | null | undefined,
): Promise<AnkiRow | null> {
  let cards: AnkiRow[];
  if (sourceNoteId !== null && sourceNoteId !== undefined) {
    const cids = await anki.findCards(`nid:${sourceNoteId}`);
    cards = cids.length > 0 ? await anki.cardsInfo(cids) : [];
  } else if (sourceCardId !== null && sourceCardId !== undefined) {
    cards = await anki.cardsInfo([sourceCardId]);
  } else {
    return null;
  }
  cards = cards.filter(present);
  let best: AnkiRow | null = null;
  for (const c of cards) {
    // Strictly greater: Python's max() keeps the first of equal intervals.
    if (best === null || (c.interval ?? 0) > (best.interval ?? 0)) best = c;
  }
  return best;
}

function schedResult(
  cid: number,
  card: AnkiRow | undefined,
  ivl: number,
  factor: number,
  error: string | null,
): Record<string, unknown> {
  const row = card ?? {};
  // setDueDate is what turns a new card into a review card (type 2); if it
  // was silently ignored the copied numbers sit on a card that is still new.
  const actual = {
    interval: row.interval ?? null,
    factor: row.factor ?? null,
    review_card: row.type === 2,
  };
  const expected = { interval: ivl, factor, review_card: true };
  const same =
    actual.interval === expected.interval &&
    actual.factor === expected.factor &&
    actual.review_card === expected.review_card;
  const result: Record<string, unknown> = same
    ? { cardId: cid, status: "copied" }
    : { cardId: cid, status: "mismatch", expected, actual };
  if (error !== null) result.error = error;
  return result;
}

function copySchedulingArgError(
  targets: number[],
  sourceCardId: number | null | undefined,
  sourceNoteId: number | null | undefined,
): string | null {
  const cardGiven = sourceCardId !== null && sourceCardId !== undefined;
  const noteGiven = sourceNoteId !== null && sourceNoteId !== undefined;
  if (cardGiven === noteGiven) {
    return "Provide exactly one of `source_card_id` or `source_note_id`.";
  }
  if (targets.length === 0) return "`target_card_ids` must not be empty.";
  if (cardGiven && targets.includes(sourceCardId)) {
    return "The source card cannot also be a target.";
  }
  return null;
}

const ids = () => z.array(z.number().int());

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(
    ctx,
    "inspect_cards",
    {
      description: "Inspect per-card state with sparse fieldset selection.\n\n    Provide EXACTLY ONE of `card_ids` or `note_ids`. When `note_ids` is given,\n    the tool resolves to all cards belonging to those notes via an `nid:` query.\n\n    Use `properties` to pick which categories of information to return. The\n    default keeps responses small; opt into the heavier categories explicitly.\n\n    Property categories:\n      - `identity` — cardId, noteId, deck, modelName\n      - `state` — suspended, queue, queue_label, type\n      - `scheduling` — ease, interval, reps, lapses, raw_due\n      - `timestamps` — modified_iso, last_review_iso (the latter only with `history`)\n      - `history` — full review log (extra AnkiConnect call). Each entry has\n        an ISO timestamp, an \"again\"/\"hard\"/\"good\"/\"easy\" rating, interval in\n        days, and time taken in ms.\n      - `fields` — cleaned, non-empty note field content (extra `notesInfo`\n        round trip). Image Occlusion notes collapse to a single placeholder.\n      - `all` — shorthand for every category above.\n\n    Default when `properties` is None: `[\"identity\", \"state\", \"scheduling\"]`.\n\n    `include_history=True` is kept as a soft-deprecated alias — equivalent to\n    adding `\"history\"` to `properties`. Prefer the new param going forward.\n\n    Args:\n        card_ids: List of card IDs to inspect.\n        note_ids: List of note IDs; expands to every card on those notes.\n        properties: List of property categories to include.\n        include_history: Soft-deprecated alias for `properties=[\"history\", ...]`.\n    ",
      annotations: READ_ONLY,
      inputSchema: {
        card_ids: optional(ids()),
        note_ids: optional(ids()),
        properties: optional(z.array(z.string())),
        include_history: z.boolean().default(false),
      },
    },
    async ({ card_ids, note_ids, properties, include_history }) => {
      const haveCards = card_ids !== null && card_ids !== undefined;
      const haveNotes = note_ids !== null && note_ids !== undefined;
      if (haveCards === haveNotes) {
        return (
          "SYSTEM_ERROR: Provide exactly one of `card_ids` or `note_ids` " +
          "(not both, not neither)."
        );
      }
      const props = resolveProperties(properties, include_history);
      if (typeof props === "string") return props;

      const anki = ctx.anki();
      let cardIds: number[];
      if (haveNotes) {
        if (note_ids.length === 0) return "SYSTEM_ERROR: `note_ids` must not be empty.";
        cardIds = await anki.findCards("nid:" + note_ids.join(","));
        // `if not ...` in Python: a null reply counts as no cards.
        if (!cardIds || cardIds.length === 0) return pyJsonDumps({ cards: [] });
      } else {
        if (card_ids!.length === 0) return "SYSTEM_ERROR: `card_ids` must not be empty.";
        cardIds = [...card_ids!];
      }

      const cardsInfo = await anki.cardsInfo(cardIds);
      const suspendedFlags = await anki.areSuspended(cardIds);
      const reviews = props.has("history") ? await anki.getReviewsOfCards(cardIds) : {};
      const fieldLookup = props.has("fields")
        ? await fieldsByNote(anki, cardsInfo)
        : new Map<number, Map<string, string>>();

      const n = Math.min(cardsInfo.length, suspendedFlags.length);
      const out: Record<string, unknown>[] = [];
      for (let i = 0; i < n; i++) {
        out.push(inspectEntry(cardsInfo[i], suspendedFlags[i], props, reviews, fieldLookup));
      }
      return pyJsonDumps({ cards: out }, { ensureAscii: false });
    },
  );

  defineTool(
    ctx,
    "update_note_fields",
    {
      description: "Update the text content of one or more fields on an existing note.\n\n    Only fields you pass in are changed; omitted fields are left alone. MathJax\n    (`<math>...</math>`) and code blocks/inline code are auto-converted to the\n    same HTML representations used by `add_note`.\n\n    Args:\n        note_id: Anki note ID (not a card ID).\n        fields: Mapping of field name -> new value.\n    ",
      annotations: DESTRUCTIVE,
      inputSchema: { note_id: z.number().int(), fields: z.record(z.string(), z.string()) },
    },
    async ({ note_id, fields }) => {
      const names = Object.keys(fields);
      if (names.length === 0) {
        return "SYSTEM_ERROR: `fields` must contain at least one field to update.";
      }
      const processed: Record<string, string> = {};
      for (const name of names) processed[name] = processFieldContent(fields[name]) as string;

      await ctx.anki().updateNoteFields({ id: note_id, fields: processed });
      return `Updated note ${note_id}. Fields modified: ${names.sort().join(", ")}.`;
    },
  );

  defineTool(
    ctx,
    "update_note_tags",
    {
      description: "Add and/or remove tags on one or more notes.\n\n    Tags MUST NOT appear in both `add` and `remove`. At least one of the two lists\n    must be non-empty.\n\n    Args:\n        note_ids: Note IDs to modify.\n        add: Tags to add (each tag should not contain spaces).\n        remove: Tags to remove.\n    ",
      annotations: EDIT,
      inputSchema: {
        note_ids: ids(),
        add: optional(z.array(z.string())),
        remove: optional(z.array(z.string())),
      },
    },
    async ({ note_ids, add: addArg, remove: removeArg }) => {
      const add = addArg ?? [];
      const remove = removeArg ?? [];
      if (note_ids.length === 0) return "SYSTEM_ERROR: `note_ids` must not be empty.";
      if (add.length === 0 && remove.length === 0) {
        return "SYSTEM_ERROR: Provide at least one of `add` or `remove`.";
      }
      const removing = new Set(remove);
      const overlap = [...new Set(add)].filter((t) => removing.has(t)).sort();
      if (overlap.length > 0) {
        return `SYSTEM_ERROR: Tags appear in both \`add\` and \`remove\`: ${overlap.join(", ")}.`;
      }

      const anki = ctx.anki();
      if (add.length > 0) await anki.addTags([...note_ids], add.join(" "));
      if (remove.length > 0) await anki.removeTags([...note_ids], remove.join(" "));

      const parts: string[] = [];
      if (add.length > 0) parts.push(`added: [${add.join(", ")}]`);
      if (remove.length > 0) parts.push(`removed: [${remove.join(", ")}]`);
      return `Updated tags on ${note_ids.length} notes — ${parts.join("; ")}.`;
    },
  );

  defineTool(
    ctx,
    "set_suspended",
    {
      description: "Suspend or unsuspend one or more cards.\n\n    Args:\n        card_ids: Card IDs to act on (not note IDs).\n        suspended: True to suspend, False to unsuspend.\n    ",
      annotations: EDIT,
      inputSchema: { card_ids: ids(), suspended: z.boolean() },
    },
    async ({ card_ids, suspended }) => {
      if (card_ids.length === 0) return "SYSTEM_ERROR: `card_ids` must not be empty.";
      const anki = ctx.anki();
      let verb: string;
      if (suspended) {
        await anki.suspend([...card_ids]);
        verb = "Suspended";
      } else {
        await anki.unsuspend([...card_ids]);
        verb = "Unsuspended";
      }
      return `${verb} ${card_ids.length} card(s).`;
    },
  );

  defineTool(
    ctx,
    "change_deck",
    {
      description: "Move cards into a different deck.\n\n    Operates on card IDs (AnkiConnect's `changeDeck` is card-scoped). If you only\n    have note IDs, call `inspect_cards(note_ids=...)` first — a single note's cards\n    can legitimately live in different decks, so this tool never silently expands\n    notes into cards.\n\n    Args:\n        card_ids: Card IDs to move.\n        deck: Target deck name (e.g. \"Spanish::Verbs\").\n    ",
      annotations: EDIT,
      inputSchema: { card_ids: ids(), deck: z.string() },
    },
    async ({ card_ids, deck }) => {
      if (card_ids.length === 0) return "SYSTEM_ERROR: `card_ids` must not be empty.";
      if (!deck) return "SYSTEM_ERROR: `deck` must not be empty.";
      await ctx.anki().changeDeck([...card_ids], deck);
      return `Moved ${card_ids.length} card(s) to deck '${deck}'.`;
    },
  );

  defineTool(
    ctx,
    "reschedule_cards",
    {
      description: "Manipulate the scheduling state of one or more cards.\n\n    Modes:\n    - `set_due`: Set the cards' due date. Requires `due`. Accepts AnkiConnect's\n      `setDueDate` spec:\n        * \"1\"   → due 1 day from now\n        * \"1-7\" → randomly due between 1 and 7 days from now\n        * \"3!\"  → due in 3 days AND reset interval to 3\n    - `forget`: Reset cards to the \"new\" queue (re-enters the learning pipeline).\n    - `relearn`: Move cards into the relearning queue.\n\n    Args:\n        card_ids: Card IDs to reschedule.\n        mode: One of \"set_due\", \"forget\", \"relearn\".\n        due: Required for `mode=\"set_due\"`; ignored otherwise.\n    ",
      annotations: DESTRUCTIVE,
      inputSchema: {
        card_ids: ids(),
        mode: z.enum(["set_due", "forget", "relearn"]),
        due: optional(z.string()),
      },
    },
    async ({ card_ids, mode, due }) => {
      if (card_ids.length === 0) return "SYSTEM_ERROR: `card_ids` must not be empty.";
      const cards = [...card_ids];
      const anki = ctx.anki();
      if (mode === "set_due") {
        if (!due) {
          return (
            "SYSTEM_ERROR: `due` is required when mode='set_due' " + "(e.g. '1', '1-7', '3!')."
          );
        }
        await anki.setDueDate(cards, due);
        return `Set due date '${due}' on ${cards.length} card(s).`;
      }
      if (mode === "forget") {
        await anki.forgetCards(cards);
        return `Forgot (reset to new) ${cards.length} card(s).`;
      }
      await anki.relearnCards(cards);
      return `Moved ${cards.length} card(s) into the relearn queue.`;
    },
  );

  defineTool(
    ctx,
    "set_card_flag",
    {
      description: "Set (or clear, with \"none\") the coloured flag on one or more cards.\n\n    Flags belong to cards, not notes: use `inspect_cards(note_ids=...)` to get\n    card IDs. Find flagged cards with `search_notes(\"flag:1\")` (1 red, 2 orange,\n    3 green, 4 blue, 5 pink, 6 turquoise, 7 purple).\n\n    Each card is re-read after the write and reported as \"set\", \"unchanged\"\n    (with the flag Anki still holds), \"unverified\" (this AnkiConnect does not\n    report flags) or \"missing\".\n\n    Args:\n        card_ids: Card IDs to flag.\n        flag: none, red, orange, green, blue, pink, turquoise or purple.\n    ",
      annotations: EDIT,
      inputSchema: { card_ids: ids(), flag: FlagName },
    },
    async ({ card_ids, flag }) => {
      if (card_ids.length === 0) return "SYSTEM_ERROR: `card_ids` must not be empty.";
      const want = FLAG_NUMBERS[flag];
      if (want === undefined) {
        return `SYSTEM_ERROR: Unknown flag '${flag}'. Use one of ${pyStrListRepr(FLAG_NAMES_IN_ORDER.slice())}.`;
      }
      const anki = ctx.anki();
      const errors = await anki.setCardValues(
        new Map(card_ids.map((cid) => [cid, { flags: want }])),
      );
      const after = byId(await anki.cardsInfo([...card_ids]));

      const results = card_ids.map((c) => flagResult(c, after.get(c), want, errors.get(c) ?? null));
      const done = results.filter((r) => r.status === "set").length;
      return pyJsonDumps({ flag, set: done, results });
    },
  );

  defineTool(
    ctx,
    "copy_scheduling",
    {
      description: "Give redesigned cards the scheduling (interval and ease) of the original.\n\n    Use after replacing a card with new ones, so they keep the original's\n    progress instead of starting as new. Give the original as exactly one of\n    `source_card_id` or `source_note_id` (a note uses its card with the longest\n    interval). Targets are made due within `due` days (AnkiConnect `setDueDate`\n    syntax; the default \"0-6\" spreads them over a week), then given the\n    source's interval and ease.\n\n    Safeguards: refuses a source that has never been reviewed, and refuses\n    targets that already have reviews unless `overwrite_history=True`, so a\n    wrong ID cannot wipe a mature card's progress. Every target is re-read and\n    reported \"copied\" or \"mismatch\" (with expected and actual values). There is\n    no rollback: redo any mismatched cards.\n\n    Args:\n        target_card_ids: Cards that receive the scheduling (usually new cards).\n        source_card_id: The original card to copy from.\n        source_note_id: Or the original note; its longest-interval card is used.\n        due: Due-date spec for the targets, e.g. \"0\", \"3\", \"0-6\".\n        overwrite_history: Allow targets that already have reviews.\n    ",
      annotations: DESTRUCTIVE,
      inputSchema: {
        target_card_ids: ids(),
        source_card_id: optional(z.number().int()),
        source_note_id: optional(z.number().int()),
        due: z.string().default("0-6"),
        overwrite_history: z.boolean().default(false),
      },
    },
    async ({ target_card_ids, source_card_id, source_note_id, due, overwrite_history }) => {
      const targets = [...target_card_ids];
      const argError = copySchedulingArgError(targets, source_card_id, source_note_id);
      if (argError !== null) return `SYSTEM_ERROR: ${argError}`;

      const anki = ctx.anki();
      const source = await resolveSource(anki, source_card_id, source_note_id);
      if (source === null) return "SYSTEM_ERROR: Source card or note not found.";
      const ivl = Math.trunc(Number(source.interval ?? 0));
      const factor = Math.trunc(Number(source.factor ?? 0));
      if (ivl <= 0) {
        return (
          `SYSTEM_ERROR: Source card ${source.cardId ?? "None"} has never been ` +
          "reviewed, so it has no scheduling to copy."
        );
      }
      if (targets.includes(source.cardId)) {
        return "SYSTEM_ERROR: The source card cannot also be a target.";
      }

      const before = byId(await anki.cardsInfo(targets));
      const missing = targets.filter((c) => !before.has(c));
      if (missing.length > 0) {
        return `SYSTEM_ERROR: Target cards not found: ${pyIntListRepr(missing)}.`;
      }
      const reviewed = targets.filter((c) => (before.get(c)!.reps ?? 0) > 0);
      if (reviewed.length > 0 && !overwrite_history) {
        return (
          `SYSTEM_ERROR: Target cards ${pyIntListRepr(reviewed)} already have reviews. ` +
          "Check the IDs; pass overwrite_history=True to replace them."
        );
      }

      await anki.setDueDate(targets, due);
      let errors: Map<number, string | null>;
      try {
        errors = await anki.setCardValues(
          new Map(targets.map((c) => [c, { ivl, factor }])),
          true,
        );
      } catch (e) {
        // The due dates are already written, so a bare error would hide
        // which cards changed. Fall through to the per-card re-read. Only
        // Python's (ValueError, RuntimeError): a lost connection or a bug
        // still surfaces as itself.
        if (!(e instanceof ValueError || e instanceof RuntimeError)) throw e;
        errors = new Map(targets.map((c) => [c, `interval/ease write failed: ${e.message}`]));
      }
      const after = byId(await anki.cardsInfo(targets));

      const results = targets.map((c) =>
        schedResult(c, after.get(c), ivl, factor, errors.get(c) ?? null),
      );
      return pyJsonDumps({
        source: { cardId: source.cardId ?? null, interval: ivl, factor },
        copied: results.filter((r) => r.status === "copied").length,
        mismatch: results.filter((r) => r.status === "mismatch").length,
        results,
      });
    },
  );
}
