/**
 * MCP Apps card-review page: port of app_tools.py and its ui:// resource.
 * Tools: open_card_review, record_card_decisions (app-only).
 *
 * Why: the redesign pipeline needs a human verdict on many cards at once, and
 * a page with buttons is quicker than typing verdicts in chat. The page only
 * records decisions; it never writes to Anki.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";

import { ADDITIVE, READ_ONLY } from "../annotations.js";
import { formatNoteClean } from "../format.js";
import { pyJsonDumps } from "../pyjson.js";
import { pyExpandUser } from "../pypath.js";
import { defineTool, optional, type ToolContext } from "../tool.js";

export const APP_MIME_TYPE = "text/html;profile=mcp-app";
export const CARD_REVIEW_URI = "ui://ankiconnect/card-review.html";
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const MAX_REVIEW_NOTES = 50;

// Triage asks "redesign, keep or suspend?" (bad/ok/suspend); approval asks
// "apply, redo or keep the original?" (approve/rework/keep_original). Distinct
// words per stage: "reject" once meant "keep" at triage and "redo" at
// approval, and a chat fallback inverted it. A note left undecided is "later".
export const VERDICTS = ["bad", "ok", "suspend", "approve", "rework", "keep_original"] as const;
export const STAGES = ["approval", "triage"]; // sorted, as Python prints it

const here = path.dirname(fileURLToPath(import.meta.url));
// Bundled, this file is dist/server.js; from source it is src/tools/app.ts.
const INSTALL_ROOT =
  path.basename(here) === "dist" ? path.dirname(here) : path.resolve(here, "../..");

/** Python's `datetime.now(UTC).isoformat()`: +00:00 and microseconds. */
function isoNow(seconds = false): string {
  const iso = new Date().toISOString().replace("Z", "");
  return `${seconds ? iso.slice(0, 19) : `${iso}000`}+00:00`;
}

/** Where verdicts go; ANKI_DECISIONS_FILE lets an overlay choose the log. */
export function decisionsPath(): string {
  const override = process.env.ANKI_DECISIONS_FILE;
  // Path(override).expanduser(): '~' and '~name' only, shown as str(Path).
  if (override) return pyExpandUser(override);
  return path.join(homedir(), ".mcp-ankiconnect", "decisions.jsonl");
}

/**
 * Append one line to `ui-events.jsonl` beside the decisions log. Best effort:
 * a logging failure must never break the tool that called it.
 */
export function logUiEvent(event: string, fields: Record<string, unknown> = {}): void {
  const record = {
    event,
    ...fields,
    // Which installed copy wrote this: Settings, plugin and .mcpb installs
    // run from different folders and can share this log.
    pid: process.pid,
    server: INSTALL_ROOT,
    at: isoNow(),
  };
  const file = path.join(path.dirname(decisionsPath()), "ui-events.jsonl");
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${pyJsonDumps(record)}\n`, "utf-8");
  } catch {
    // best effort
  }
}

export interface ClientInfo {
  extensions?: Record<string, unknown>;
  name: string;
}

/** The connected client's announced extensions and name, or null outside a session. */
function clientInfo(server: McpServer): ClientInfo | null {
  const caps = server.server.getClientCapabilities() as
    | { extensions?: Record<string, unknown> }
    | undefined;
  const name = server.server.getClientVersion()?.name;
  if (caps === undefined || name === undefined) return null;
  return { extensions: caps.extensions, name };
}

/**
 * Whether the connected app announced MCP Apps support, and its name. A hint,
 * not proof: the reference host renders without announcing, and Cowork
 * announced yet drew nothing.
 */
export function hostPageSupport(info: ClientInfo | null): [boolean, string] {
  if (info === null) return [false, "unknown"];
  const ui = info.extensions?.[UI_EXTENSION];
  const mimeTypes =
    typeof ui === "object" && ui !== null ? (ui as { mimeTypes?: unknown }).mimeTypes : undefined;
  const supported = Array.isArray(mimeTypes) && mimeTypes.includes(APP_MIME_TYPE);
  return [supported, info.name];
}

/** A SYSTEM_ERROR result, flagged as an error to the host. */
function errorResult(message: string): CallToolResult {
  return { content: [{ type: "text", text: `SYSTEM_ERROR: ${message}` }], isError: true };
}

interface ReviewData {
  stage: string;
  page_supported: boolean;
  host: string;
  notes: Record<string, unknown>[];
  missing: number[];
}

/**
 * The model's view of a review: one line if a page shows, else the notes.
 * structuredContent feeds the page; repeating every card in the text would
 * put the whole batch in the model's context twice.
 */
function summary(data: ReviewData): string {
  const gone = data.missing.length > 0 ? `, ${data.missing.length} not found` : "";
  const head = `${data.notes.length} notes${gone}`;
  if (data.page_supported) {
    return (
      `Opened the review page for ${head} in ${data.host}. Wait for the ` +
      "user's submit message; if they say no page appeared, use chat."
    );
  }
  return (
    `${data.host} did not announce MCP Apps support, so the review page ` +
    `may not appear (${head}). Ask the user whether they can see it; if not, ` +
    "present these notes in chat:\n" +
    pyJsonDumps(data.notes, { ensureAscii: false })
  );
}

/**
 * The review data as plain JSON for structuredContent, which the SDK
 * serialises with JSON.stringify (a Map would come out as {}). Field order
 * is the host's JSON.parse's to keep, exactly as with Python's dict.
 */
function structured(data: ReviewData): Record<string, unknown> {
  const notes = data.notes.map((note) =>
    note.fields instanceof Map ? { ...note, fields: Object.fromEntries(note.fields) } : note,
  );
  return { ...data, notes };
}

/** The page from dist/ui beside the bundle, else the source copy in ui/. */
function readPage(): string {
  const candidates = [
    path.join(here, "ui", "card_review.html"),
    path.join(INSTALL_ROOT, "dist", "ui", "card_review.html"),
    path.join(INSTALL_ROOT, "ui", "card_review.html"),
  ];
  for (const file of candidates) {
    try {
      return readFileSync(file, "utf-8");
    } catch {
      // try the next location
    }
  }
  throw new Error("card_review.html not found");
}

/** Python's repr of a list of strings: ['a', 'b']. */
function pyList(items: readonly string[]): string {
  return `[${items.map((s) => `'${s}'`).join(", ")}]`;
}

const CardDecision = z.object({
  note_id: z.number().int(),
  decision: z.enum(VERDICTS),
  comment: z.string().optional(),
});

/** The page's `_meta`, on both the listed resource and its read contents. */
const PAGE_META = {
  ui: {
    // The page loads Space Grotesk; hosts block undeclared origins.
    csp: {
      resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"],
    },
    // It draws its own bold border, so skip the host's card border.
    prefersBorder: false,
  },
};

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerResource(
    "card-review",
    CARD_REVIEW_URI,
    {
      title: "Card review",
      description: "Interactive page for reviewing Anki notes one at a time.",
      mimeType: APP_MIME_TYPE,
      _meta: PAGE_META,
    },
    async (uri) => {
      logUiEvent("page_fetched", { host: hostPageSupport(clientInfo(server))[1] });
      // FastMCP copies the meta onto the contents too; hosts read it there.
      return {
        contents: [{ uri: uri.href, mimeType: APP_MIME_TYPE, text: readPage(), _meta: PAGE_META }],
      };
    },
  );

  defineTool(
    ctx,
    "open_card_review",
    {
      description:
        "Show notes on a one-card-at-a-time review page, in MCP Apps hosts.\n\n    The user's verdicts are written to the decisions log (not to Anki), and the\n    page posts a summary message into the conversation when they submit. The\n    text result says whether the connected app announced MCP Apps support.\n    Announcement is only a hint (some hosts draw pages without it, some\n    announce it and draw nothing): if the user can't see the page, present the\n    notes in chat. When support was not announced, the text carries the notes.\n\n    Args:\n        note_ids: Notes to review, in display order (at most 50).\n        context: Optional note ID (as a string) -> text shown under the card,\n            e.g. the triage reason or a proposed redesign.\n        stage: \"triage\" (buttons Redesign / Keep / Suspend, recorded as bad /\n            ok / suspend) or \"approval\" (Apply / Rework / Keep original, recorded as\n            approve / rework / keep_original).\n    ",
      annotations: READ_ONLY,
      structuredOutput: false,
      _meta: {
        ui: { resourceUri: CARD_REVIEW_URI, visibility: ["model", "app"] },
        // Deprecated flat key, kept for hosts that still read it (spec 2026-01-26).
        "ui/resourceUri": CARD_REVIEW_URI,
      },
      inputSchema: {
        note_ids: z.array(z.number().int()),
        context: optional(z.record(z.string(), z.string())),
        stage: z.string().default("triage"),
      },
    },
    async ({ note_ids, context, stage }) => {
      if (!STAGES.includes(stage)) {
        return errorResult(`\`stage\` must be one of ${pyList(STAGES)}.`);
      }
      if (note_ids.length === 0) return errorResult("`note_ids` must not be empty.");
      if (note_ids.length > MAX_REVIEW_NOTES) {
        return errorResult(`at most ${MAX_REVIEW_NOTES} notes per page.`);
      }
      const rows = await ctx.anki().notesInfo(note_ids);
      // AnkiConnect answers {} for an unknown id.
      const found = new Map(
        rows.filter((n) => n && Object.keys(n).length > 0).map((n) => [n.noteId, n]),
      );
      const notes = note_ids
        .filter((id) => found.has(id))
        .map((id) => ({
          ...formatNoteClean(found.get(id)!),
          context: context?.[String(id)] ?? null,
        }));
      const missing = note_ids.filter((id) => !found.has(id));
      const [supported, host] = hostPageSupport(clientInfo(server));
      logUiEvent("review_opened", { notes: notes.length, page_supported: supported, host });
      const data: ReviewData = { stage, page_supported: supported, host, notes, missing };
      return {
        content: [{ type: "text", text: summary(data) }],
        structuredContent: structured(data),
      };
    },
  );

  defineTool(
    ctx,
    "record_card_decisions",
    {
      description:
        "Append the review page's verdicts to the decisions log (JSONL).\n\n    App-only: hosts hide it from the model, so a verdict in the log always\n    came from a human click. Nothing in Anki changes.\n\n    Args:\n        decisions: One entry per note: note_id, decision (bad/ok/suspend\n            at triage, approve/rework/keep_original at approval) and an optional comment.\n    ",
      annotations: ADDITIVE,
      _meta: { ui: { visibility: ["app"] } },
      inputSchema: { decisions: z.array(CardDecision) },
    },
    async ({ decisions }) => {
      const bad = decisions.filter((d) => !(VERDICTS as readonly string[]).includes(d.decision));
      if (bad.length > 0) {
        return `SYSTEM_ERROR: unknown decision(s) ${pyJsonDumps(bad)}; use ${pyList([...VERDICTS].sort())}.`;
      }
      const file = decisionsPath();
      mkdirSync(path.dirname(file), { recursive: true });
      const stamp = isoNow(true);
      const lines = decisions.map((d) => `${pyJsonDumps({ ...d, recorded_at: stamp })}\n`);
      appendFileSync(file, lines.join(""), "utf-8");

      logUiEvent("decisions_recorded", { count: decisions.length });
      const counts = new Map<string, number>();
      for (const d of decisions) counts.set(d.decision, (counts.get(d.decision) ?? 0) + 1);
      const tally = [...counts.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([verdict, n]) => `${n} ${verdict}`)
        .join(", ");
      return `Recorded ${decisions.length} decisions (${tally}) in ${file}.`;
    },
  );
}
