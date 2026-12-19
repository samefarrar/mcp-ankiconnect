/**
 * ANKI_TOOLS: `all` (default), `safe` (all but delete_notes) or `read`
 * (read-only plus sync). Port of main.apply_tool_mode.
 *
 * A filter for honest agents, not a security boundary: whoever holds the
 * AnkiConnect key can still call it directly.
 */
import { ValueError } from "./exceptions.js";
import { pyRepr } from "./pyfmt.js";
import type { ToolContext } from "./tool.js";

/** Dropped in `safe` mode: deleting notes is the one write the journal cannot undo. */
export const ASK_TIER: ReadonlySet<string> = new Set(["delete_notes"]);

/**
 * The chosen mode, validated. index.ts calls this at startup so a bad
 * ANKI_TOOLS stops the server in HTTP mode too, where servers are only
 * created per session (Python validates in main() before mcp.run).
 */
export function toolMode(mode?: string): "all" | "safe" | "read" {
  const chosen = mode || (process.env.ANKI_TOOLS ?? "all");
  if (chosen !== "all" && chosen !== "safe" && chosen !== "read") {
    throw new ValueError(`ANKI_TOOLS must be all, safe or read, not ${pyRepr(chosen)}`);
  }
  return chosen;
}

export function applyToolMode(ctx: ToolContext, mode?: string): void {
  // ANKI_ONLY="a,b": keep just these tools (a narrow view, e.g. numbers-only for Voyager).
  const only = (process.env.ANKI_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (only.length) {
    for (const [name, entry] of [...ctx.tools]) {
      if (!only.includes(name)) {
        entry.tool.remove();
        ctx.tools.delete(name);
      }
    }
    return;
  }
  const chosen = toolMode(mode);
  if (chosen === "all") return;
  for (const [name, entry] of [...ctx.tools]) {
    const readOnly = entry.annotations.readOnlyHint === true;
    const keep = chosen === "safe" ? !ASK_TIER.has(name) : readOnly || name === "sync";
    if (!keep) {
      entry.tool.remove();
      ctx.tools.delete(name);
    }
  }
}
