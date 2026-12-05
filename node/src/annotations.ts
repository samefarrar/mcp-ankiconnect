/**
 * Tool annotation presets. Clients use these hints to auto-approve safe calls
 * and gate risky ones, so every tool declares one (defineTool requires it).
 * Defined once so semantics stay consistent. Same values as server.py.
 */
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

export const READ_ONLY: ToolAnnotations = Object.freeze({
  readOnlyHint: true,
  openWorldHint: false,
});

/** Creates new data without touching existing data. */
export const ADDITIVE: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
});

/** Reversible changes to existing data; repeating the call is harmless. */
export const EDIT: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/** Overwrites or removes data that cannot be recovered from within Anki. */
export const DESTRUCTIVE: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
});

/** Talks to a service outside the local collection (AnkiWeb). */
export const NETWORK: ToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
});
