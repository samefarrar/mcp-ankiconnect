/**
 * Core tools: port of the tools and private helpers in server.py.
 * Tools: num_cards_due_today, list_decks_and_notes, get_examples,
 * fetch_due_cards_for_review, submit_reviews, add_note, store_media_file,
 * search_notes. See PORT_PLAN.md.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";

import { ADDITIVE, DESTRUCTIVE, READ_ONLY } from "../annotations.js";
import type { AnkiConnectClient, AnkiRow } from "../client.js";
import { EXCLUDE_STRINGS, MAX_FUTURE_DAYS, RATING_TO_EASE } from "../config.js";
import { ValueError } from "../exceptions.js";
import {
  buildNotePayload,
  cleanFieldHtml,
  deckClause,
  formatNoteClean,
  frontPreview,
} from "../format.js";
import { CLAUDE_REVIEW_INSTRUCTIONS, FLASHCARD_GUIDELINES } from "../prompts.js";
import { pyIndex, pyLen, pyRepr, pyStr, pyTruthy } from "../pyfmt.js";
import { pyJsonDumps } from "../pyjson.js";
import { defineTool, optional, type ToolContext } from "../tool.js";
import { DESCRIPTIONS } from "./coreDescriptions.js";

// --- Helpers ----------------------------------------------------------------

/**
 * Card IDs due on a day relative to today (0 = today).
 *
 * `is:due` already means due today or overdue, learning cards included
 * (Anki's own "Due"); `prop:due=0` would drop those. Later days add
 * `prop:due<=N`.
 */
export async function findDueCardIds(
  client: AnkiConnectClient,
  deck: string | null | undefined,
  day = 0,
): Promise<number[]> {
  if (day < 0) throw new ValueError("Day must be non-negative.");
  let query = day === 0 ? "is:due -is:suspended" : `is:due -is:suspended prop:due<=${day}`;
  if (deck) query += ` ${deckClause(deck)}`;
  const cardIds = await client.findCards(query);
  console.error(`Found ${cardIds.length} cards for query: ${query}`);
  return cardIds;
}

/**
 * The Anki query for example notes. findNotes ignores `sort:` directives
 * (a browser-UI feature), so ordering and sampling happen in code.
 */
export function buildExampleQuery(deck: string | null | undefined, sample: string): string {
  const parts = ["-is:suspended", ...EXCLUDE_STRINGS.map((ex) => `-note:*${ex}*`)];
  if (deck) parts.push(deckClause(deck));
  switch (sample) {
    case "recent":
      parts.push("added:7");
      break;
    case "most_reviewed":
      parts.push("prop:reps>10");
      break;
    case "best_performance":
      parts.push("prop:lapses<3 is:review");
      break;
    case "mature":
      parts.push("prop:ivl>=21 -is:learn");
      break;
    case "young":
      parts.push("is:review prop:ivl<=7 -is:learn");
      break;
    case "random":
      parts.push("is:review");
      break;
  }
  return parts.join(" ");
}

/** Notes for `get_examples`: cleaned content, no noteId. */
export function formatExampleNotes(notesInfo: AnkiRow[]): AnkiRow[] {
  return notesInfo.map((note) => {
    const cleaned = formatNoteClean(note);
    return { modelName: cleaned.modelName, fields: cleaned.fields, tags: cleaned.tags };
  });
}

/** Notes for `search_notes` with return_card_content=True (keeps noteId). */
export function formatSearchResults(notesInfo: AnkiRow[]): AnkiRow[] {
  return notesInfo.map((note) => ({ ...formatNoteClean(note) }));
}

/** Notes for `search_notes` default mode: ids, tags and a short Front preview. */
export function formatSearchPreviews(notesInfo: AnkiRow[], previewChars = 80): AnkiRow[] {
  return notesInfo.map((note) => ({
    noteId: note.noteId ?? null,
    modelName: note.modelName ?? "UnknownModel",
    tags: note.tags ?? [],
    preview: frontPreview(note, previewChars),
  }));
}

/**
 * Cards as XML-like text for the LLM. Field values go through
 * cleanFieldHtml first; fields that come out empty are skipped.
 */
export function formatCardsForLlm(cardsInfo: AnkiRow[]): string {
  const formatted = cardsInfo.map((card) => {
    // Python's card.get("cardId", "UNKNOWN_ID"): an explicit null is "None".
    const cardId = card.cardId === undefined ? "UNKNOWN_ID" : pyStr(card.cardId);
    const fields: AnkiRow = card.fields ?? {};
    const questionOrder = card.fieldOrder ?? 0;
    const question: string[] = [];
    const answer: string[] = [];
    // Array.prototype.sort is stable, like Python's sorted().
    const items = Object.entries(fields).sort(
      ([, a], [, b]) => (a?.order ?? 0) - (b?.order ?? 0),
    );
    for (const [name, data] of items) {
      const value = cleanFieldHtml(data?.value ?? "");
      if (!value) continue;
      const tag = name.toLowerCase().replaceAll(" ", "_");
      const part = `<${tag}>${value}</${tag}>`;
      if ((data?.order ?? -1) === questionOrder) question.push(part);
      else answer.push(part);
    }
    const questionStr =
      question.length > 0 ? question.join("") : "<error>Question field not found</error>";
    const answerStr =
      answer.length > 0 ? answer.join(" ") : "<error>Answer fields not found</error>";
    return (
      `<card id="${cardId}">\n` +
      `  <question>${questionStr}</question>\n` +
      `  <answer>${answerStr}</answer>\n` +
      "</card>"
    );
  });
  return formatted.join("\n\n");
}

/** Python's random.sample for one list: k distinct items, in random order. */
function sample<T>(items: T[], k: number): T[] {
  const pool = [...items];
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, k);
}


const RATINGS = ["wrong", "hard", "good", "easy"] as const;
const SAMPLES = /^(random|recent|most_reviewed|best_performance|mature|young)$/;

// --- Tools ------------------------------------------------------------------

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(
    ctx,
    "num_cards_due_today",
    {
      description: DESCRIPTIONS.num_cards_due_today,
      annotations: READ_ONLY,
      inputSchema: { deck: optional(z.string()) },
    },
    async ({ deck }) => {
      const anki = ctx.anki();
      const cardIds = await findDueCardIds(anki, deck, 0);
      const deckMsg = deck ? ` in deck '${deck}'` : " across all decks";
      return `There are ${cardIds.length} cards due today${deckMsg}.`;
    },
  );

  defineTool(
    ctx,
    "list_decks_and_notes",
    {
      description: DESCRIPTIONS.list_decks_and_notes,
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const anki = ctx.anki();
      const excluded = (name: string) =>
        EXCLUDE_STRINGS.some((ex) => name.toLowerCase().includes(ex.toLowerCase()));
      const decks = (await anki.deckNames()).filter((d) => !excluded(d));

      const noteTypes: { name: string; fields: string[] }[] = [];
      for (const model of await anki.modelNames()) {
        if (excluded(model)) continue;
        try {
          noteTypes.push({ name: model, fields: await anki.modelFieldNames(model) });
        } catch (error) {
          console.error(`Could not get fields for model '${model}': ${error}. Skipping.`);
        }
      }

      const deckList =
        decks.length > 0
          ? `You have ${decks.length} filtered decks: ${decks.join(", ")}`
          : "No filtered decks found.";
      let noteTypesStr = "No filtered note types found.";
      if (noteTypes.length > 0) {
        const lines = noteTypes.map((nt) => {
          const fieldStr = nt.fields.map((f) => `"${f}": "string"`).join(", ");
          return `- ${nt.name}: { ${fieldStr} }`;
        });
        noteTypesStr = "Your filtered note types and their fields are:\n" + lines.join("\n");
      }
      return `${deckList}\n\n${noteTypesStr}`;
    },
  );

  defineTool(
    ctx,
    "get_examples",
    {
      description: DESCRIPTIONS.get_examples,
      annotations: READ_ONLY,
      inputSchema: {
        deck: optional(z.string()),
        limit: z.number().int().min(1).default(5),
        sample: z
          .string()
          .regex(SAMPLES)
          .default("random")
          .describe(
            "Sampling technique: random, recent (added last 7d), most_reviewed (>10 reps), best_performance (<3 lapses), mature (ivl>=21d), young (ivl<=7d)",
          ),
      },
    },
    async ({ deck, limit, sample: how }) => {
      const anki = ctx.anki();
      const noteIds = await anki.findNotes(buildExampleQuery(deck, how));
      // `if not note_ids` in Python: a null reply counts as no notes.
      if (!noteIds || noteIds.length === 0) {
        return `No example notes found matching criteria (Sample: ${how}, Deck: ${deck || "Any"}).`;
      }
      const sampled =
        how === "random" && noteIds.length > limit ? sample(noteIds, limit) : noteIds.slice(0, limit);
      if (sampled.length === 0) {
        return `No example notes found after sampling/limiting (Sample: ${how}, Deck: ${deck || "Any"}).`;
      }
      const examples = formatExampleNotes(await anki.notesInfo(sampled));
      // Compact JSON: indentation roughly doubles whitespace bytes for no LLM benefit.
      const examplesJson = pyJsonDumps(examples, { ensureAscii: false });
      return `${FLASHCARD_GUIDELINES}\n\nHere are some examples based on your criteria:\n${examplesJson}`;
    },
  );

  defineTool(
    ctx,
    "fetch_due_cards_for_review",
    {
      description: DESCRIPTIONS.fetch_due_cards_for_review,
      annotations: READ_ONLY,
      inputSchema: {
        deck: optional(z.string()),
        limit: z.number().int().min(1).default(5).describe("Max cards to fetch."),
        today_only: z
          .boolean()
          .default(true)
          .describe("True=only today's cards, False=cards due up to MAX_FUTURE_DAYS ahead."),
      },
    },
    async ({ deck, limit, today_only }) => {
      const anki = ctx.anki();
      const maxDay = today_only ? 0 : MAX_FUTURE_DAYS;
      const cardIds = (await findDueCardIds(anki, deck, maxDay)).slice(0, limit);
      if (cardIds.length === 0) {
        const deckMsg = deck ? ` in deck '${deck}'` : "";
        const whenMsg = today_only ? "today" : `within the next ${maxDay} days`;
        return `No cards found due ${whenMsg}${deckMsg}.`;
      }
      const cardsText = formatCardsForLlm(await anki.cardsInfo(cardIds));
      // A function replacement, so `$` in card text is not a pattern.
      return CLAUDE_REVIEW_INSTRUCTIONS.replaceAll("{{flashcards}}", () => cardsText);
    },
  );

  defineTool(
    ctx,
    "submit_reviews",
    {
      description: DESCRIPTIONS.submit_reviews,
      annotations: DESTRUCTIVE, // rescheduling cannot be undone here
      inputSchema: {
        reviews: z.array(
          z.partialRecord(
            z.enum(["card_id", "rating"]),
            z.union([z.number().int(), z.enum(RATINGS)]),
          ),
        ),
      },
    },
    async ({ reviews }) => {
      if (reviews.length === 0) return "No reviews provided to submit.";

      const answers: { cardId: number; ease: number }[] = [];
      const errors: string[] = [];
      for (const review of reviews) {
        const cardId = review.card_id;
        const rating = pyStr(review.rating ?? "").toLowerCase();
        if (typeof cardId !== "number" || !Number.isInteger(cardId)) {
          errors.push(
            `Invalid card_id '${pyStr(cardId)}' in review: ${pyRepr(review)}. Must be an integer.`,
          );
          continue;
        }
        if (!Object.hasOwn(RATING_TO_EASE, rating)) {
          const valid = Object.keys(RATING_TO_EASE).map(pyRepr).join(", ");
          errors.push(
            `Invalid rating '${rating}' for card_id ${cardId}. Must be one of: [${valid}].`,
          );
          continue;
        }
        answers.push({ cardId, ease: RATING_TO_EASE[rating] });
      }
      if (errors.length > 0) {
        return `SYSTEM_ERROR: Could not submit reviews due to validation errors:\n${errors.join("\n")}`;
      }
      if (answers.length === 0) return "No valid reviews found to submit after validation.";

      const anki = ctx.anki();
      const results: unknown = await anki.answerCards(answers);
      // Results are taken to follow the input order; a short reply counts as
      // failure. len(), indexing and truthiness are Python's, so an odd reply
      // (null, a number, a dict) fails the way it does there.
      const count = pyLen(results);
      let ok = 0;
      let failed = 0;
      const messages = reviews.map((review, i) => {
        const success = i < count ? pyIndex(results, i) : false;
        if (pyTruthy(success)) {
          ok++;
          return `Card ${review.card_id}: Marked as '${review.rating}' successfully.`;
        }
        failed++;
        return `Card ${review.card_id}: Failed to mark as '${review.rating}'.`;
      });
      const summary = `Review submission summary: ${ok} successful, ${failed} failed.`;
      return `${summary}\n${messages.join("\n")}`;
    },
  );

  defineTool(
    ctx,
    "add_note",
    {
      description: DESCRIPTIONS.add_note,
      annotations: ADDITIVE,
      inputSchema: {
        deckName: z.string(),
        modelName: z.string(),
        fields: z.record(z.string(), z.string()),
        tags: optional(z.array(z.string())),
        picture: optional(
          z.array(z.record(z.string(), z.union([z.string(), z.array(z.string())]))),
        ),
      },
    },
    async ({ deckName, modelName, fields, tags, picture }) => {
      const payload = buildNotePayload(deckName, modelName, fields, tags, picture);
      const anki = ctx.anki();
      const noteId = await anki.addNote(payload);
      if (noteId) {
        let message = `Successfully created note with ID: ${noteId} in deck '${deckName}'.`;
        if (picture && picture.length > 0) message += ` (${picture.length} image(s) attached)`;
        return message;
      }
      return (
        `SYSTEM_ERROR: Failed to add note to deck '${deckName}'. ` +
        "AnkiConnect did not return a note ID or indicated failure."
      );
    },
  );

  defineTool(
    ctx,
    "store_media_file",
    {
      description: DESCRIPTIONS.store_media_file,
      annotations: DESTRUCTIVE, // overwrites a same-named media file
      inputSchema: {
        filename: z.string(),
        url: optional(z.string()),
        data: optional(z.string()),
        path: optional(z.string()),
      },
    },
    async ({ filename, url, data, path }) => {
      if (!url && !data && !path) {
        return "SYSTEM_ERROR: Must provide either 'url', 'data', or 'path' for the media file.";
      }
      const anki = ctx.anki();
      const stored = await anki.storeMediaFile({
        filename,
        url: url ?? null,
        data: data ?? null,
        path: path ?? null,
      });
      if (stored) {
        return (
          `Successfully stored media file as '${stored}'. ` +
          `Reference it in card fields with: <img src="${stored}">`
        );
      }
      return `SYSTEM_ERROR: Failed to store media file '${filename}'.`;
    },
  );

  defineTool(
    ctx,
    "search_notes",
    {
      description: DESCRIPTIONS.search_notes,
      annotations: READ_ONLY,
      inputSchema: {
        query: z.string().describe("Anki search query string"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe("Maximum number of notes to return"),
        return_card_content: z
          .boolean()
          .default(false)
          .describe(
            "If False (default), each result returns noteId/modelName/tags plus a short cleaned preview of the Front field. If True, each result returns cleaned, non-empty field content for the whole note.",
          ),
      },
    },
    async ({ query, limit, return_card_content }) => {
      const anki = ctx.anki();
      const noteIds = await anki.findNotes(query);
      if (noteIds.length === 0) {
        return pyJsonDumps(
          { query, total_found: 0, notes: [], message: "No notes found matching the query." },
          { ensureAscii: false },
        );
      }
      const notesInfo = await anki.notesInfo(noteIds.slice(0, limit));
      const notes = return_card_content
        ? formatSearchResults(notesInfo)
        : formatSearchPreviews(notesInfo);
      const result: Record<string, unknown> = {
        query,
        total_found: noteIds.length,
        returned: notes.length,
        notes,
      };
      if (noteIds.length > limit) {
        result.message =
          `Showing ${limit} of ${noteIds.length} matching notes. ` +
          "Refine your query or increase limit for more results.";
      }
      return pyJsonDumps(result, { ensureAscii: false });
    },
  );
}
