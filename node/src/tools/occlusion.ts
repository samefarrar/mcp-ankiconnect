/**
 * Image occlusion tools (Node only; the Python server has no equivalent):
 * preview_image_occlusion and add_image_occlusion.
 *
 * The flow they support: the user shares a labelled diagram, Claude decides
 * which labels are tested and which are removed, places pixel boxes by eye,
 * checks them on a preview, and adds one native Anki "Image Occlusion" note
 * (Anki 23.10+). Removed labels are painted white in a new copy of the
 * image, because Anki's always-shown `c0` shapes are only verified for text.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";

import { ADDITIVE, READ_ONLY } from "../annotations.js";
import type { AnkiConnectClient } from "../client.js";
import { ValueError } from "../exceptions.js";
import { buildNotePayload } from "../format.js";
import {
  clipBox,
  cloneRaster,
  decodeImage,
  drawNumber,
  encodePng,
  fillBox,
  numberTagSize,
  strokeBox,
  type Box,
  type Raster,
  type Rgba,
} from "../image.js";
import { defineTool, optional, type ToolContext } from "../tool.js";

export const IO_MODEL = "Image Occlusion";

/** This module's tools, which the Python server does not have. */
export const NODE_ONLY_TOOLS: readonly string[] = ["preview_image_occlusion", "add_image_occlusion"];

const DESCRIPTIONS = {
  preview_image_occlusion:
    "Preview an image occlusion before adding it: returns the image with the\n" +
    "    removed labels painted white and each tested box outlined and numbered\n" +
    "    by card, plus the image's size in pixels.\n\n" +
    "    Workflow:\n" +
    "    1. Call with empty `tested` to read the image's pixel size.\n" +
    "    2. Look at the image and place boxes by eye, in pixels of the original\n" +
    "       image: [x0, y0, x1, y1], top-left to bottom-right, covering the\n" +
    "       whole label text. `pad` grows every box a few pixels.\n" +
    "    3. Call again and check the preview: every tested label fully inside\n" +
    "       its box, no box clipping a neighbouring label, every removed label\n" +
    "       gone. Adjust the boxes and preview again until it is right.\n" +
    "    4. Show the user the preview and get their approval, then call\n" +
    "       `add_image_occlusion` with the same arguments.\n\n" +
    "    Args:\n" +
    "        image: The diagram: {path} (absolute local file, preferred),\n" +
    "            {data} (base64) or {url}. PNG, JPEG or WebP.\n" +
    "        tested: Labels to test, each {label, box: [x0, y0, x1, y1], group?}.\n" +
    "            Each item is its own card; items sharing a `group` number are\n" +
    "            hidden together on one card. Cards are numbered in order of\n" +
    "            first appearance.\n" +
    "        removed: Boxes of labels to paint out (not tested, not shown).\n" +
    "        pad: Pixels added on every side of every box (default 3).\n    ",
  add_image_occlusion:
    "Add one native Anki Image Occlusion note from a labelled diagram.\n\n" +
    "    Only call this after `preview_image_occlusion` with the same arguments\n" +
    "    and after the user has approved that preview. Removed labels are\n" +
    "    painted white in a new PNG copy of the image, which is stored in Anki's\n" +
    "    media folder; the original file is not changed. Each tested item\n" +
    "    becomes a masked card (same `group` = one card). The Comments field\n" +
    "    records which label each card tests. The note is read back and its\n" +
    "    card count checked; `inspect_cards(note_ids=[id], properties=[\"fields\"])`\n" +
    "    shows the stored Occlusion text.\n\n" +
    "    Needs Anki 23.10 or later (the built-in \"Image Occlusion\" note type).\n\n" +
    "    Args:\n" +
    "        image: Same as for `preview_image_occlusion`.\n" +
    "        tested: Same as for `preview_image_occlusion`.\n" +
    "        removed: Same as for `preview_image_occlusion`.\n" +
    "        deck: Deck to add the note to.\n" +
    "        tags: Optional tags.\n" +
    "        header: Optional text shown above the image on both sides.\n" +
    "        back_extra: Optional text shown on the answer side only.\n" +
    "        pad: Pixels added on every side of every box (default 3).\n" +
    "        hide_all_guess_one: True (default) keeps the other masks covered on\n" +
    "            each question; False shows the other labels.\n    ",
} as const;

// --- Schemas ----------------------------------------------------------------

const ImageSource = z
  .object({
    path: z.string().optional().describe("Absolute path of a local image file."),
    data: z.string().optional().describe("Base64-encoded image bytes."),
    url: z.string().optional().describe("http(s) URL of the image."),
  })
  .describe("The image: exactly one of path, data or url.");

const BoxSchema = z
  .array(z.number())
  .length(4)
  .describe("[x0, y0, x1, y1] in pixels of the original image.");

const TestedItem = z.object({
  label: z.string().describe("The label's text, for the preview and Comments."),
  box: BoxSchema,
  group: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Items with the same group are hidden together on one card."),
});

type ImageSourceType = z.infer<typeof ImageSource>;
type TestedItemType = z.infer<typeof TestedItem>;

const SHARED_SHAPE = {
  image: ImageSource,
  tested: z.array(TestedItem),
  removed: z.array(BoxSchema).default([]),
  pad: z.number().int().min(0).default(3),
};

// --- Planning (pure, so the field text and boxes are testable) --------------

export interface Mask {
  /** Card number, 1-based, in order of first appearance. */
  card: number;
  label: string;
  /** Padded and clipped to the image. */
  box: Box;
}

export interface OcclusionPlan {
  width: number;
  height: number;
  masks: Mask[];
  removed: Box[];
  /** Number of distinct cards the note should generate. */
  cards: number;
}

/** Round, pad and clip one box; `what` names it in errors. */
function prepareBox(raw: number[], pad: number, width: number, height: number, what: string): Box {
  if (raw.length !== 4 || !raw.every(Number.isFinite)) {
    throw new ValueError(`${what}: a box is four numbers [x0, y0, x1, y1]`);
  }
  const [x0, y0, x1, y1] = raw.map(Math.round);
  if (x1 <= x0 || y1 <= y0) {
    throw new ValueError(`${what}: box [${raw.join(", ")}] needs x1 > x0 and y1 > y0`);
  }
  const clipped = clipBox([x0 - pad, y0 - pad, x1 + pad, y1 + pad], width, height);
  if (clipped === null) {
    throw new ValueError(`${what}: box [${raw.join(", ")}] is outside the ${width}x${height} image`);
  }
  return clipped;
}

/**
 * Turn the tool arguments into masks with card numbers. Items without a
 * group each get their own card; items sharing a group share one. Cards
 * are renumbered 1..n in order of first appearance, so the numbers the
 * preview shows are the card numbers Anki will use.
 */
export function planOcclusion(
  width: number,
  height: number,
  tested: TestedItemType[],
  removed: number[][],
  pad: number,
): OcclusionPlan {
  const cardOf = new Map<string, number>();
  const masks = tested.map((item, i) => {
    const key = item.group === undefined ? `item:${i}` : `group:${item.group}`;
    if (!cardOf.has(key)) cardOf.set(key, cardOf.size + 1);
    const box = prepareBox(item.box, pad, width, height, `tested '${item.label}'`);
    return { card: cardOf.get(key)!, label: item.label, box };
  });
  const removedBoxes = removed.map((b, i) =>
    prepareBox(b, pad, width, height, `removed box ${i + 1}`),
  );
  return { width, height, masks, removed: removedBoxes, cards: cardOf.size };
}

/** Anki's number style: 4 decimals, leading zero dropped (.1333, 0, 1). */
export function ioNumber(value: number): string {
  const text = String(Math.round(value * 10000) / 10000);
  return text.startsWith("0.") ? text.slice(1) : text;
}

/** Escape a shape property value as Anki's IO parser expects. */
export function escapeIoValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll(":", "\\:");
}

/**
 * The Occlusion field: one `{{cN::image-occlusion:rect:...}}<br>` per mask,
 * coordinates as fractions of the image's width and height.
 */
export function occlusionField(plan: OcclusionPlan, hideAllGuessOne: boolean): string {
  return plan.masks
    .map(({ card, box: [x0, y0, x1, y1] }) => {
      const props: [string, number][] = [
        ["left", x0 / plan.width],
        ["top", y0 / plan.height],
        ["width", (x1 - x0) / plan.width],
        ["height", (y1 - y0) / plan.height],
      ];
      let shape = "image-occlusion:rect";
      for (const [key, value] of props) shape += `:${key}=${escapeIoValue(ioNumber(value))}`;
      if (hideAllGuessOne) shape += ":oi=1";
      return `{{c${card}::${shape}}}<br>`;
    })
    .join("");
}

// --- Rendering --------------------------------------------------------------

const WHITE: Rgba = [255, 255, 255, 255];
/** One colour per card in the preview, so grouped boxes match. */
const CARD_COLOURS: Rgba[] = [
  [214, 39, 40, 255],
  [31, 119, 180, 255],
  [44, 160, 44, 255],
  [148, 103, 189, 255],
  [255, 127, 14, 255],
  [23, 190, 207, 255],
  [140, 86, 75, 255],
  [190, 40, 140, 255],
];

/** The image as the note will store it: removed boxes painted white. */
export function paintRemoved(raster: Raster, plan: OcclusionPlan): Raster {
  const out = cloneRaster(raster);
  for (const box of plan.removed) fillBox(out, box, WHITE);
  return out;
}

/** Scale for outlines and digits: readable on small and large images. */
function markScale(raster: Raster): number {
  return Math.max(2, Math.round(Math.min(raster.width, raster.height) / 300));
}

/** The preview: removed painted out, tested boxes outlined and numbered. */
export function renderPreview(raster: Raster, plan: OcclusionPlan): Raster {
  const out = paintRemoved(raster, plan);
  const scale = markScale(out);
  for (const { card, box } of plan.masks) {
    const colour = CARD_COLOURS[(card - 1) % CARD_COLOURS.length];
    strokeBox(out, box, colour, Math.max(2, Math.round(scale / 1.5)));
    const text = String(card);
    const [tw, th] = numberTagSize(text, scale);
    // Beside the box (left, else right), so the tag hides no label text;
    // inside its top-left corner when neither side has room.
    let tx = box[0];
    if (box[0] - tw >= 0) tx = box[0] - tw;
    else if (box[2] + tw <= out.width) tx = box[2];
    const ty = Math.max(0, Math.min(box[1], out.height - th));
    drawNumber(out, text, tx, ty, scale, colour);
  }
  return out;
}

// --- Image input ------------------------------------------------------------

/** Read the image bytes from exactly one of path, data or url. */
export async function loadImageBytes(source: ImageSourceType): Promise<Uint8Array> {
  const given = (["path", "data", "url"] as const).filter((k) => source[k]);
  if (given.length !== 1) {
    throw new ValueError("image needs exactly one of path, data or url");
  }
  if (source.path) {
    const path = source.path.replace(/^~(?=$|\/)/, homedir());
    try {
      return new Uint8Array(await readFile(path));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      throw new ValueError(`cannot read image file ${path}: ${code}`);
    }
  }
  if (source.data) {
    const b64 = source.data.replace(/^data:[^,]*,/, "");
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    if (bytes.length === 0) throw new ValueError("image data is empty or not base64");
    return bytes;
  }
  const response = await fetch(source.url!, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new ValueError(`could not download image: HTTP ${response.status} from ${source.url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function loadPlan(args: {
  image: ImageSourceType;
  tested: TestedItemType[];
  removed: number[][];
  pad: number;
}): Promise<{ raster: Raster; plan: OcclusionPlan }> {
  const raster = await decodeImage(await loadImageBytes(args.image));
  const plan = planOcclusion(raster.width, raster.height, args.tested, args.removed, args.pad);
  return { raster, plan };
}

function describeMasks(plan: OcclusionPlan): string {
  return plan.masks.map((m) => `c${m.card} ${m.label} [${m.box.join(",")}]`).join("; ");
}

// --- Adding -----------------------------------------------------------------

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** The Comments field: which label each card tests, for later edits. */
function commentsField(plan: OcclusionPlan): string {
  const byCard = new Map<number, string[]>();
  for (const m of plan.masks) byCard.set(m.card, [...(byCard.get(m.card) ?? []), m.label]);
  return [...byCard].map(([card, labels]) => `c${card}: ${escapeHtml(labels.join(" + "))}`).join("<br>");
}

/** AnkiConnect errors worth a hint instead of a bare SYSTEM_ERROR. */
function addNoteHint(message: string): string | null {
  if (/model was not found/i.test(message)) {
    return (
      `The note type '${IO_MODEL}' was not found. It is built into Anki 23.10 and ` +
      "later; ask the user to update Anki (in another language it may have a " +
      "translated name)."
    );
  }
  if (/duplicate/i.test(message)) {
    return (
      "Anki rejected the note as a duplicate: a note in this deck has the same " +
      "Occlusion field. If it is a different image, nudge one box by a pixel and add again."
    );
  }
  return null;
}

async function addAndVerify(
  client: AnkiConnectClient,
  payload: Record<string, unknown>,
): Promise<{ noteId: number; cards: number; stored: string | null } | string> {
  let noteId: number;
  try {
    noteId = await client.addNote(payload);
  } catch (error) {
    const hint = error instanceof ValueError ? addNoteHint(error.message) : null;
    if (hint !== null) return `SYSTEM_ERROR: ${hint} Details: ${error instanceof Error ? error.message : ""}`;
    throw error;
  }
  const [note] = await client.notesInfo([noteId]);
  const stored = note?.fields?.Occlusion?.value ?? null;
  const cards = (await client.findCards(`nid:${noteId}`)).length;
  return { noteId, cards, stored };
}

// --- Registration -----------------------------------------------------------

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(
    ctx,
    "preview_image_occlusion",
    {
      description: DESCRIPTIONS.preview_image_occlusion,
      inputSchema: SHARED_SHAPE,
      annotations: READ_ONLY,
      structuredOutput: false,
    },
    async (args): Promise<CallToolResult> => {
      const { raster, plan } = await loadPlan(args);
      const png = encodePng(renderPreview(raster, plan));
      const lines = [
        `Image size: ${raster.width}x${raster.height} px (boxes are in these pixels).`,
        plan.masks.length > 0
          ? `${plan.cards} card(s); boxes after pad=${args.pad}: ${describeMasks(plan)}.`
          : "No tested boxes yet: place them by eye in these pixels and preview again.",
        `Removed (painted white): ${plan.removed.length} box(es).`,
      ];
      return {
        content: [
          { type: "text", text: lines.join("\n") },
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
        ],
      };
    },
  );

  defineTool(
    ctx,
    "add_image_occlusion",
    {
      description: DESCRIPTIONS.add_image_occlusion,
      inputSchema: {
        ...SHARED_SHAPE,
        deck: z.string(),
        tags: optional(z.array(z.string())),
        header: optional(z.string()),
        back_extra: optional(z.string()),
        hide_all_guess_one: z.boolean().default(true),
      },
      annotations: ADDITIVE,
    },
    async (args) => {
      const { raster, plan } = await loadPlan(args);
      if (plan.masks.length === 0) {
        throw new ValueError("tested is empty: an image occlusion note needs at least one mask");
      }
      const png = encodePng(paintRemoved(raster, plan));
      const filename = `image-occlusion-${createHash("sha256").update(png).digest("hex").slice(0, 16)}.png`;
      const occlusion = occlusionField(plan, args.hide_all_guess_one);
      const fields = {
        Occlusion: occlusion,
        Image: "",
        Header: args.header ?? "",
        "Back Extra": args.back_extra ?? "",
        Comments: commentsField(plan),
      };
      const picture = [{ data: png.toString("base64"), filename, fields: ["Image"] }];
      const payload = buildNotePayload(args.deck, IO_MODEL, fields, args.tags, picture);
      const added = await addAndVerify(ctx.anki(), payload);
      if (typeof added === "string") return added;
      return reportAdded(added, plan, filename, args.deck, occlusion);
    },
  );
}

function reportAdded(
  added: { noteId: number; cards: number; stored: string | null },
  plan: OcclusionPlan,
  filename: string,
  deck: string,
  occlusion: string,
): string {
  const lines = [
    `Added Image Occlusion note ${added.noteId} to deck '${deck}' with ${added.cards} card(s).`,
    `Image stored as ${filename} (${plan.width}x${plan.height}, ${plan.removed.length} label(s) painted out).`,
    `Cards: ${plan.masks.map((m) => `c${m.card} ${m.label}`).join("; ")}.`,
  ];
  if (added.cards !== plan.cards) {
    lines.push(
      `WARNING: expected ${plan.cards} card(s), one per distinct group, but the note has ` +
        `${added.cards}. Ask the user to open it in Anki's Image Occlusion editor.`,
    );
  }
  if (added.stored !== null && added.stored !== occlusion) {
    lines.push("WARNING: the stored Occlusion field differs from what was sent.");
  }
  return lines.join("\n");
}
