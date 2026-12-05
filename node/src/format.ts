/**
 * Formatting helpers shared by several tool modules (Python: the private
 * helpers in server.py that edit_tools, collection_tools and app_tools
 * import). Helpers used by one module only live in that module.
 */
import type { AnkiRow } from "./client.js";
import { PY_WS, pyCollapseWs, pyRstrip, pyStrip } from "./pyfmt.js";

/**
 * Search clause for a deck (and its subdecks). Why one helper: several query
 * builders need it, and quoting rules for deck names with spaces must stay
 * identical across them.
 */
export function deckClause(deck: string): string {
  return `"deck:${deck}"`;
}

/**
 * Ease as a multiplier (2.5), from cardsInfo's per-mille `factor`.
 * A float in Python: wrap with pyFloat() when it goes into JSON.
 */
export function ease(card: AnkiRow): number {
  return (card.factor || 0) / 1000.0;
}

/** Identity keys every card-returning tool shares, from a cardsInfo row. */
export function cardHeader(card: AnkiRow): { cardId: unknown; noteId: unknown; deck: unknown } {
  return {
    cardId: card.cardId ?? null,
    noteId: card.note ?? null,
    deck: card.deckName ?? null,
  };
}

// --- Field cleaning (Anki -> LLM direction) ---------------------------------

/** div/span/font wrappers: pure presentation; inner text is kept. */
const PRESENTATION_WRAPPER_RE = /<\/?(?:div|span|font)\b[^>]*>/gi;
/** <br>, <br/>, <br /> in any spelling. Becomes a single space. */
const BR_RE = new RegExp(`<br[${PY_WS}]*/?>`, "gi");
/** <img ... src="..."> becomes "[image: <basename>]". */
const IMG_RE = /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*\/?>/gi;
/** style/color/align attributes left on kept tags (<b style="...">). */
const NOISY_ATTR_RE = new RegExp(`[${PY_WS}]+(?:style|color|align)=("[^"]*"|'[^']*')`, "gi");
const ENTITY_REPLACEMENTS: [string, string][] = [
  ["&nbsp;", " "],
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
];

/** The filename portion of an <img src> value (no URL path). */
function imgBasename(src: string): string {
  const slash = src.lastIndexOf("/");
  return src.slice(slash + 1) || src;
}

/**
 * Strip presentation noise from an Anki field, preserving meaning.
 *
 * Removes <div>/<span>/<font> wrappers, <br>, style/color/align attributes
 * and common entities; replaces <img src="X"> with "[image: X]". Keeps
 * <b>/<i>/<u>/<code>/<pre>/<sub>/<sup>, cloze markers and inline text.
 * Returns non-strings unchanged.
 */
export function cleanFieldHtml<T>(content: T): T | string {
  if (typeof content !== "string") return content;
  // Images first, before tag stripping eats the <img>; the spaces keep
  // back-to-back images apart and are collapsed at the end.
  let result = content.replace(IMG_RE, (_m, src: string) => ` [image: ${imgBasename(src)}] `);
  result = result.replace(BR_RE, " ");
  result = result.replace(PRESENTATION_WRAPPER_RE, "");
  result = result.replace(NOISY_ATTR_RE, "");
  result = result.replaceAll("<pre><code>", "<code>").replaceAll("</code></pre>", "</code>");
  for (const [entity, replacement] of ENTITY_REPLACEMENTS) {
    result = result.replaceAll(entity, replacement);
  }
  return pyStrip(pyCollapseWs(result));
}

/**
 * Image Occlusion models pack ~10 fields of SVG mask references that are
 * pure noise to an LLM; callers collapse them to one placeholder.
 */
export function isImageOcclusionModel(modelName: string): boolean {
  return modelName.toLowerCase().startsWith("image occlusion");
}

/** The field that holds a native Image Occlusion note's mask clozes. */
export const OCCLUSION_FIELD = "Occlusion";

/**
 * Anki's built-in Image Occlusion note (23.10+) keeps its masks as text in
 * an `Occlusion` field, unlike the old add-on's SVG references, so it is
 * worth showing. Recognised by that field on an Image Occlusion model.
 */
export function isNativeImageOcclusion(note: AnkiRow): boolean {
  const fields = note.fields;
  return (
    isImageOcclusionModel(note.modelName ?? "") &&
    typeof fields === "object" && fields !== null &&
    Object.prototype.hasOwnProperty.call(fields, OCCLUSION_FIELD)
  );
}

export interface CleanNote {
  noteId: unknown;
  modelName: string;
  /**
   * A Map, not an object: a plain object would list integer-like field
   * names ("1", "2") first, where Python keeps the note's field order.
   */
  fields: Map<string, string>;
  tags: unknown;
}

/**
 * A notesInfo/cardsInfo `fields` object as [name, {value, order}] entries in
 * the note type's field order. AnkiConnect sends fields in that order, and
 * Python keeps it; JSON.parse has already moved integer-like names first, so
 * the order is rebuilt from each field's `order` (a stable sort, so fields
 * without one keep their place).
 */
export function orderedFieldEntries(fields: unknown): [string, AnkiRow][] {
  const entries = Object.entries((fields ?? {}) as AnkiRow) as [string, AnkiRow][];
  const orderOf = (data: AnkiRow): number | null =>
    typeof data === "object" && data !== null && typeof data.order === "number"
      ? data.order
      : null;
  if (!entries.every(([, data]) => orderOf(data) !== null)) return entries;
  return entries.sort(([, a], [, b]) => orderOf(a)! - orderOf(b)!);
}

/**
 * A notesInfo entry in a token-efficient shape for the LLM. Drops fields
 * whose cleaned value is empty; collapses the old add-on's Image Occlusion
 * notes, but shows a native one's Occlusion field raw (a Node-only change).
 */
export function formatNoteClean(note: AnkiRow): CleanNote {
  const modelName: string = note.modelName ?? "UnknownModel";
  const fields = new Map<string, string>();
  const native = isNativeImageOcclusion(note);
  if (isImageOcclusionModel(modelName) && !native) {
    fields.set("Image", "[image-occlusion]");
  } else {
    for (const [name, data] of orderedFieldEntries(note.fields)) {
      const raw = data?.value ?? "";
      // Node only: the native note's masks stay raw, so Claude can check
      // the boxes it stored (cleaning would drop the <br> separators).
      const cleaned = native && name === OCCLUSION_FIELD ? raw : cleanFieldHtml(raw);
      if (cleaned) fields.set(name, cleaned as string);
    }
  }
  return { noteId: note.noteId ?? null, modelName, fields, tags: note.tags ?? [] };
}

/**
 * Short cleaned preview of the Front field (or the order-0 field). Accepts a
 * notesInfo or a cardsInfo row, so every tool that shows "which card is
 * this?" truncates and cleans identically.
 */
export function frontPreview(item: AnkiRow, previewChars = 80): string {
  if (isImageOcclusionModel(item.modelName ?? "")) return "[image-occlusion]";
  const fields: AnkiRow = item.fields ?? {};
  let front = fields.Front;
  if (front === undefined || front === null) {
    front = Object.values(fields).find(
      (f) => typeof f === "object" && f !== null && f.order === 0,
    );
  }
  const raw = typeof front === "object" && front !== null ? (front.value ?? "") : "";
  let cleaned = cleanFieldHtml(raw);
  if (typeof cleaned === "string") {
    const chars = Array.from(cleaned); // code points, like Python slicing
    if (chars.length > previewChars) {
      cleaned = pyRstrip(chars.slice(0, previewChars).join("")) + "…";
    }
  }
  return (cleaned as string) || "";
}

// --- LLM -> Anki direction ---------------------------------------------------

/** ```lang\n...``` fences; whitespace as Python's `\s` defines it. */
const FENCE = "```";
const CODE_FENCE_RE = new RegExp(
  `${FENCE}([\\p{L}\\p{N}_]+)?[${PY_WS}]*\\n?([\\s\\S]*?)${FENCE}`,
  "gu",
);

/** MathJax and code blocks, converted before sending fields to Anki. */
export function processFieldContent<T>(content: T): T | string {
  if (typeof content !== "string") {
    console.error(`Field content is not a string (type: ${typeof content}). Returning as-is.`);
    return content;
  }
  // 1. <math>...</math> -> \(...\)
  let value = content.replaceAll("<math>", "\\(").replaceAll("</math>", "\\)");
  // 2. ```lang\n...\n``` -> <pre><code class="language-lang">...</code></pre>
  value = value.replace(CODE_FENCE_RE, (_m, lang, body) =>
    lang
      ? `<pre><code class="language-${lang}">${body}</code></pre>`
      : `<pre><code>${body}</code></pre>`,
  );
  // 3. `...` -> <code>...</code>
  return value.replace(/`([^`]+)`/g, "<code>$1</code>");
}

/**
 * An AnkiConnect note with our field conversions applied. Why shared:
 * `add_note` and `add_notes` must convert MathJax/code and set duplicate
 * options identically, or batch-added cards render differently.
 */
export function buildNotePayload(
  deckName: string,
  modelName: string,
  fields: Record<string, string>,
  tags?: string[] | null,
  picture?: AnkiRow[] | null,
): AnkiRow {
  const payload: AnkiRow = {
    deckName,
    modelName,
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [k, processFieldContent(v)]),
    ),
    tags: tags ?? [],
    options: { allowDuplicate: false, duplicateScope: "deck" },
  };
  if (picture && picture.length > 0) payload.picture = picture;
  return payload;
}
