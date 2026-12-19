/**
 * Build the McpServer: instructions, the search-syntax resource, and every
 * tool module's tools. Port of the FastMCP setup in server.py and main.py's
 * module imports.
 *
 * Seam: each module under src/tools exports `register(server, ctx)`; a change usually
 * touches only its own module.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListPromptsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { SEARCH_SYNTAX_GUIDE, SERVER_INSTRUCTIONS, register as registerPrompts } from "./prompts.js";
import { createContext, type ContextOptions, type ToolContext } from "./tool.js";
import { applyToolMode } from "./toolMode.js";
import { register as registerApp } from "./tools/app.js";
import { register as registerCollection } from "./tools/collection.js";
import { register as registerCore } from "./tools/core.js";
import { register as registerEdit } from "./tools/edit.js";
import { register as registerOcclusion } from "./tools/occlusion.js";
import { register as registerOps } from "./tools/ops.js";
import { VERSION } from "./version.js";

export const SERVER_NAME = "mcp-ankiconnect";

export interface CreateServerOptions extends Partial<ContextOptions> {
  /** ANKI_TOOLS mode; default: the env var, else "all". */
  toolMode?: string;
}

export function createServer(options: CreateServerOptions = {}): {
  server: McpServer;
  ctx: ToolContext;
} {
  const server = new McpServer(
    { name: SERVER_NAME, version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const ctx = createContext(server, options);
  registerSearchSyntax(server);
  // Same order as Python's tools/list: server.py, app, collection, edit.
  registerCore(server, ctx);
  registerApp(server, ctx);
  registerCollection(server, ctx);
  registerEdit(server, ctx);
  // Node-only tools come after every tool the Python server has.
  registerOcclusion(server, ctx);
  registerOps(server, ctx);
  registerPrompts(server, ctx);
  advertiseEmptyPrompts(server);
  applyToolMode(ctx, options.toolMode);
  return { server, ctx };
}

/**
 * FastMCP always advertises the prompts capability and answers prompts/list
 * with an empty list; do the same, so a client that lists prompts gets [] here
 * too rather than "method not found".
 */
function advertiseEmptyPrompts(server: McpServer): void {
  server.server.registerCapabilities({ prompts: {} });
  server.server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [] }));
}

/**
 * Why a resource: clients can attach it on demand instead of every tool
 * description repeating the syntax.
 */
function registerSearchSyntax(server: McpServer): void {
  server.registerResource(
    "anki-search-syntax",
    "anki://docs/search-syntax",
    {
      description: "Cheat sheet for Anki's search query syntax.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: SEARCH_SYNTAX_GUIDE }],
    }),
  );
}
