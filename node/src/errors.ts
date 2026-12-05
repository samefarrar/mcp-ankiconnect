/**
 * The tool wrapper: Python's `handle_anki_connection_error` + `_run_tool` and
 * launcher.with_notes. Tools never throw to the host; every exception becomes
 * a "SYSTEM_ERROR: ..." string the model can act on, and a launch NOTE
 * recorded during the call is put in front of the result.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { AnkiConnectionError, AnkiLaunchError, ValueError } from "./exceptions.js";
import { captureNotes } from "./launcher.js";

/** An image result (Python: FastMCP `Image`): base64 data and its MIME type. */
export interface ImageReturn {
  type: "image";
  data: string;
  mimeType: string;
}

/**
 * What a tool handler may return:
 * - string: the usual case (Python `-> str`)
 * - CallToolResult: full control (open_card_review)
 * - ImageReturn: an image block (retrieve_media_file)
 * - a plain object: Python dict results (the launch note goes in `note`)
 */
export type ToolReturn = string | CallToolResult | ImageReturn | Record<string, unknown>;

export function isImageReturn(value: unknown): value is ImageReturn {
  return (
    typeof value === "object" && value !== null &&
    (value as { type?: unknown }).type === "image" &&
    typeof (value as { data?: unknown }).data === "string"
  );
}

export function isCallToolResult(value: unknown): value is CallToolResult {
  return (
    typeof value === "object" && value !== null &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

/**
 * Wrap a tool function: exceptions become SYSTEM_ERROR strings and launch
 * notes are prepended. `name` stands in for Python's `func.__name__`.
 */
export function handleAnkiConnectionError<A extends unknown[], R extends ToolReturn>(
  name: string,
  fn: (...args: A) => Promise<R>,
): (...args: A) => Promise<R | string> {
  return async (...args: A) => {
    const [result, notes] = await captureNotes(() => runTool(name, () => fn(...args)));
    return withNotes(result, notes);
  };
}

/** Call a tool, turning every exception into a SYSTEM_ERROR string. */
export async function runTool<R>(name: string, fn: () => Promise<R>): Promise<R | string> {
  try {
    return await fn();
  } catch (error) {
    return systemError(name, error);
  }
}

/** The SYSTEM_ERROR text for an exception, by class, as in `_run_tool`. */
export function systemError(name: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof AnkiLaunchError) {
    console.error(`Anki launch failed in tool '${name}': ${message}`);
    return `SYSTEM_ERROR: ${message}`;
  }
  if (error instanceof AnkiConnectionError) {
    console.error(`Caught Anki connection error in tool '${name}': ${message}`);
    return (
      "SYSTEM_ERROR: Cannot connect to Anki. " +
      "Please inform the user that they need to start their Anki application " +
      "and ensure the AnkiConnect add-on is installed and enabled before proceeding. " +
      `Details: ${message}`
    );
  }
  if (error instanceof ValueError) {
    console.error(`Caught Anki API error in tool '${name}': ${message}`);
    return (
      `SYSTEM_ERROR: An error occurred communicating with Anki: ${message}. ` +
      "Please inform the user about the error."
    );
  }
  console.error(`An unexpected error occurred in tool '${name}':`, error);
  return (
    `SYSTEM_ERROR: An unexpected error occurred while executing the Anki tool '${name}'. ` +
    `Details: ${message}`
  );
}

/**
 * Put the notes in front of a text result, in a dict's `note` field, or in
 * both views of a CallToolResult (first text block for the model,
 * structuredContent for the review page). Images are returned unchanged:
 * they have no place for text.
 */
export function withNotes<R>(result: R, notes: string[]): R {
  if (notes.length === 0) return result;
  const text = notes.join("\n");
  if (typeof result === "string") return `${text}\n${result}` as R;
  if (isImageReturn(result)) return result;
  if (isCallToolResult(result)) return withNotesOnFullResult(result, text) as R;
  if (typeof result === "object" && result !== null && !Array.isArray(result)) {
    return { ...(result as object), note: text } as R;
  }
  return result;
}

function withNotesOnFullResult(result: CallToolResult, text: string): CallToolResult {
  const content = [...result.content];
  const first = content.findIndex((c) => c.type === "text");
  if (first === -1) content.unshift({ type: "text", text });
  else {
    const block = content[first] as { type: "text"; text: string };
    content[first] = { ...block, text: `${text}\n${block.text}` };
  }
  const structured = result.structuredContent;
  return {
    ...result,
    content,
    ...(structured !== undefined ? { structuredContent: { ...structured, note: text } } : {}),
  };
}
