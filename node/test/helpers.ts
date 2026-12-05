/**
 * Test doubles. The Python tests mock `AnkiConnectClient.invoke`; here the
 * HTTP layer is faked instead (`fakeAnki`), so the real client, retry and
 * error wrapper run in every tool test. Nothing here can launch Anki:
 * `connectServer` passes a fake launcher unless a test supplies its own.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult, ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";

import type { FetchLike, Recoverer } from "../src/client.js";
import { createServer, type CreateServerOptions } from "../src/server.js";
import type { ToolContext } from "../src/tool.js";

export const URL = "http://localhost:8765";

/** One AnkiConnect request as the fake received it. */
export interface AnkiCall {
  action: string;
  params: Record<string, unknown>;
  body: Record<string, unknown>;
}

/**
 * A handler per AnkiConnect action: its return value becomes `result`.
 * Throw `ankiError("msg")` to make AnkiConnect reply {result: null, error}.
 * Throw `refused()` / `timedOut()` to fail at the connection level.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON
export type ActionHandler = (params: any, call: AnkiCall) => unknown;

export class AnkiReplyError extends Error {}

/** Make the fake reply with AnkiConnect's {result: null, error: message}. */
export function ankiError(message: string): AnkiReplyError {
  return new AnkiReplyError(message);
}

/** What undici's fetch throws when nothing listens on the port. */
export function refused(): Error {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8765"), {
    code: "ECONNREFUSED",
  });
  return Object.assign(new TypeError("fetch failed"), { cause });
}

/** What fetch throws when AbortSignal.timeout fires (Anki busy). */
export function timedOut(): Error {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

export interface FakeAnki {
  fetch: FetchLike;
  /** Every request, in order (multi sub-actions are not expanded). */
  calls: AnkiCall[];
  /** Calls of one action. */
  callsOf(action: string): AnkiCall[];
  /** Replace or add handlers mid-test. */
  handlers: Record<string, ActionHandler | unknown>;
}

/**
 * A fake AnkiConnect. `handlers[action]` is a function of params or a fixed
 * result. `multi` is answered by running each sub-action's handler, so tests
 * of add_notes / set_card_values only define addNote / setSpecificValueOfCard.
 * An action with no handler throws, so a test never silently gets null.
 */
export function fakeAnki(handlers: Record<string, ActionHandler | unknown> = {}): FakeAnki {
  const calls: AnkiCall[] = [];
  const fake: FakeAnki = {
    calls,
    handlers,
    callsOf: (action) => calls.filter((c) => c.action === action),
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const call: AnkiCall = {
        action: String(body.action),
        params: (body.params ?? {}) as Record<string, unknown>,
        body,
      };
      calls.push(call);
      const reply = answer(fake.handlers, call);
      return new Response(JSON.stringify(reply), { status: 200 });
    },
  };
  return fake;
}

function answer(
  handlers: Record<string, ActionHandler | unknown>,
  call: AnkiCall,
): { result: unknown; error: string | null } {
  if (call.action === "multi" && !("multi" in handlers)) {
    const actions = call.params.actions as Record<string, unknown>[];
    return {
      result: actions.map((a) =>
        answer(handlers, {
          action: String(a.action),
          params: (a.params ?? {}) as Record<string, unknown>,
          body: a,
        }),
      ),
      error: null,
    };
  }
  if (!(call.action in handlers)) {
    throw new Error(`fakeAnki: no handler for action '${call.action}'`);
  }
  const handler = handlers[call.action];
  try {
    const result = typeof handler === "function" ? (handler as ActionHandler)(call.params, call) : handler;
    return { result: result ?? null, error: null };
  } catch (error) {
    if (error instanceof AnkiReplyError) return { result: null, error: error.message };
    throw error; // refused() etc. reject the fetch itself
  }
}

/** A launcher that never launches (a remote AnkiConnect, as far as it knows). */
export const NO_LAUNCH: Recoverer = { recover: async () => false };

export const noSleep = async (): Promise<void> => {};

export interface Connected {
  client: Client;
  ctx: ToolContext;
  anki: FakeAnki;
  /** Call a tool; returns the full CallToolResult. */
  call(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  /** Call a tool and return its first text block (most tools return one). */
  text(name: string, args?: Record<string, unknown>): Promise<string>;
}

/**
 * The real server over an in-memory transport, backed by a fake AnkiConnect.
 * Use it to test tools exactly as a client sees them: schema validation,
 * JSON pre-parse, SYSTEM_ERROR strings and structuredContent included.
 */
export async function connectServer(
  anki: FakeAnki = fakeAnki(),
  options: CreateServerOptions & {
    /** Register extra test-only tools before the client connects. */
    setup?: (ctx: ToolContext) => void;
    /** What the test client announces at initialize (e.g. MCP Apps extensions). */
    clientCapabilities?: ClientCapabilities;
    clientName?: string;
  } = {},
): Promise<Connected> {
  const { setup, clientCapabilities, clientName, ...serverOptions } = options;
  const { server, ctx } = createServer({
    baseUrl: URL,
    launcher: NO_LAUNCH,
    fetch: anki.fetch,
    sleep: noSleep,
    toolMode: "all",
    ...serverOptions,
  });
  setup?.(ctx);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client(
    { name: clientName ?? "test", version: "0" },
    { capabilities: clientCapabilities ?? {} },
  );
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    const block = result.content.find((c) => c.type === "text");
    if (block === undefined || block.type !== "text") {
      throw new Error(`tool ${name} returned no text block`);
    }
    return block.text;
  };
  return { client, ctx, anki, call, text };
}
