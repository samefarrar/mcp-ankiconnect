/**
 * Entry point (Python: main.py). stdio by default; ANKI_MCP_TRANSPORT=http
 * serves streamable HTTP on ANKI_MCP_HOST:ANKI_MCP_PORT for agents in other
 * containers and for the MCP Apps reference host.
 *
 * Logs go to stderr only: stdout is the MCP stream.
 */
import { randomUUID } from "node:crypto";

import express, { type Request, type Response } from "express";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import { ankiDayRolloverHour } from "./config.js";
import { transportSecurity, transportSecurityMiddleware } from "./httpSecurity.js";
import { AnkiLauncher } from "./launcher.js";
import { pyInt } from "./pyfmt.js";
import { createServer } from "./server.js";
import { toolMode } from "./toolMode.js";

async function main(): Promise<void> {
  console.error("Starting MCP-AnkiConnect server");
  // Python fails at startup on these: config.py reads the rollover hour at
  // import and main() applies ANKI_TOOLS before mcp.run, in both transports.
  ankiDayRolloverHour();
  toolMode();
  if (process.env.ANKI_MCP_TRANSPORT === "http") {
    await serveHttp();
    return;
  }
  const { server } = createServer();
  await server.connect(new StdioServerTransport());
}

/** One McpServer per session; all share one launcher (one lock, one backoff). */
async function serveHttp(): Promise<void> {
  const host = process.env.ANKI_MCP_HOST ?? "127.0.0.1";
  const port = pyInt(process.env.ANKI_MCP_PORT ?? "8000"); // int(): '80x' raises
  const launcher = AnkiLauncher.fromEnv();
  const app = express();
  // Host/Origin/Content-Type checks before the body is read, as in Python.
  app.use(transportSecurityMiddleware(transportSecurity()));
  app.use(express.json());
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  app.post("/mcp", async (req: Request, res: Response) => {
    const id = req.header("mcp-session-id");
    let transport = id ? sessions.get(id) : undefined;
    if (!transport) {
      if (id || !isInitializeRequest(req.body)) {
        res.status(400).json({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: no valid session ID" },
          id: null,
        });
        return;
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => void sessions.set(sid, created),
      });
      created.onclose = () => {
        if (created.sessionId) sessions.delete(created.sessionId);
      };
      await createServer({ launcher }).server.connect(created);
      transport = created;
    }
    await transport.handleRequest(req, res, req.body);
  });

  const bySession = async (req: Request, res: Response) => {
    const transport = sessions.get(req.header("mcp-session-id") ?? "");
    if (!transport) {
      res.status(400).send("Invalid or missing session ID");
      return;
    }
    await transport.handleRequest(req, res);
  };
  app.get("/mcp", bySession);
  app.delete("/mcp", bySession);

  app.listen(port, host, () => {
    console.error(`Serving MCP over streamable HTTP at http://${host}:${port}/mcp`);
  });
}

main().catch((error) => {
  console.error("Fatal:", error);
  process.exit(1);
});
