/**
 * The module seam. Each tool module exports `register(server, ctx)` and calls
 * `defineTool(ctx, ...)` once per tool. `ctx` hands out the AnkiConnect
 * client and records every tool so ANKI_TOOLS filtering can remove some.
 *
 * defineTool does what FastMCP's decorators did in Python:
 * - wraps the handler in handleAnkiConnectionError (SYSTEM_ERROR strings,
 *   launch NOTE prepending);
 * - for string results, publishes outputSchema {result: string} and returns
 *   structuredContent {result}, as FastMCP does for `-> str` tools;
 * - JSON-decodes string arguments sent for non-string parameters
 *   ("[1,2]" for a list), as FastMCP's pre-parse step does.
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";

import { AnkiConnectClient, type FetchLike, type Recoverer, type Sleep } from "./client.js";
import { ANKI_CONNECT_URL } from "./config.js";
import {
  handleAnkiConnectionError,
  isCallToolResult,
  isImageReturn,
  type ToolReturn,
} from "./errors.js";
import { AnkiLauncher } from "./launcher.js";
import { pyJsonDumps } from "./pyjson.js";

export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export interface RegisteredEntry {
  name: string;
  annotations: ToolAnnotations;
  tool: RegisteredTool;
}

export interface ContextOptions {
  /** AnkiConnect URL; default: detected ANKI_CONNECT_URL. */
  baseUrl: string;
  /** Opens Anki on a refused connection; null disables recovery. */
  launcher: Recoverer | null;
  /** Injected in tests to fake AnkiConnect's HTTP layer. */
  fetch?: FetchLike;
  /** Injected in tests so retries do not wait. */
  sleep?: Sleep;
}

export interface ToolContext {
  readonly server: McpServer;
  /** A client for one tool call (Python: `async with get_anki_client()`). */
  anki(): AnkiConnectClient;
  /** Every tool defineTool registered, in order. */
  readonly tools: Map<string, RegisteredEntry>;
}

export function createContext(
  server: McpServer,
  options: Partial<ContextOptions> = {},
): ToolContext {
  const baseUrl = options.baseUrl ?? ANKI_CONNECT_URL;
  // Created once per server, like Python's module-level LAUNCHER, so the
  // lock and backoff span tool calls.
  const launcher = options.launcher === undefined ? AnkiLauncher.fromEnv() : options.launcher;
  return {
    server,
    tools: new Map(),
    anki: () =>
      new AnkiConnectClient({
        baseUrl,
        launcher,
        fetch: options.fetch,
        sleep: options.sleep,
      }),
  };
}

export interface ToolSpec<S extends z.ZodRawShape> {
  /** The Python docstring, verbatim (FastMCP sends it as the description). */
  description: string;
  title?: string;
  /** Parameter schemas, Python names. Use `optional()` for `X | None = None`. */
  inputSchema: S;
  /** One of the presets in annotations.ts. Required, as in Python's test. */
  annotations: ToolAnnotations;
  _meta?: Record<string, unknown>;
  /**
   * true (default): string results also go in structuredContent {result},
   * with outputSchema {result: string}. Set false for tools Python declares
   * with structured_output=False or that return a CallToolResult/image.
   */
  structuredOutput?: boolean;
}

export type ToolHandler<S extends z.ZodRawShape> = (
  args: z.infer<z.ZodObject<S>>,
  extra: ToolExtra,
) => Promise<ToolReturn>;

const RESULT_SHAPE = { result: z.string() };

export function defineTool<S extends z.ZodRawShape>(
  ctx: ToolContext,
  name: string,
  spec: ToolSpec<S>,
  handler: ToolHandler<S>,
): RegisteredTool {
  const structured = spec.structuredOutput ?? true;
  const wrapped = handleAnkiConnectionError(name, handler);
  const callback = async (args: z.infer<z.ZodObject<S>>, extra: ToolExtra) =>
    toCallToolResult(await wrapped(args, extra), structured);
  const tool = ctx.server.registerTool(
    name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: preParseJson(spec.inputSchema),
      ...(structured ? { outputSchema: RESULT_SHAPE } : {}),
      annotations: spec.annotations,
      _meta: spec._meta,
    },
    // The SDK's generic callback type does not follow our preprocessed shape.
    callback as never,
  );
  ctx.tools.set(name, { name, annotations: spec.annotations, tool });
  return tool;
}

/** Turn a handler's return value into the MCP result FastMCP would send. */
export function toCallToolResult(result: ToolReturn, structured: boolean): CallToolResult {
  if (typeof result === "string") {
    const content: CallToolResult["content"] = [{ type: "text", text: result }];
    return structured ? { content, structuredContent: { result } } : { content };
  }
  if (isImageReturn(result)) {
    return { content: [{ type: "image", data: result.data, mimeType: result.mimeType }] };
  }
  if (isCallToolResult(result)) return result;
  const text = pyJsonDumps(result, { indent: 2, ensureAscii: false });
  return { content: [{ type: "text", text }] };
}

/** Python `X | None = None`: accepts the value, null or absence. */
export function optional<T extends z.ZodType>(schema: T) {
  // `X | None = None`: FastMCP advertises `"default": null`, and an omitted
  // argument reaches the handler as null, so mirror both.
  return schema.nullish().default(null);
}

const STRING_PROBE = "\u0000probe";

/**
 * FastMCP JSON-decodes a string sent for a non-string parameter, because
 * some clients stringify lists and objects. Do the same per field.
 */
function preParseJson<S extends z.ZodRawShape>(shape: S): S {
  const out: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(shape)) {
    const schema = field as z.ZodType;
    out[key] = schema.safeParse(STRING_PROBE).success
      ? schema
      : z.preprocess(decodeJsonString, schema);
  }
  return out as unknown as S;
}

function decodeJsonString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
