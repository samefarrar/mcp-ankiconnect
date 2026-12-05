// Dump what an MCP server advertises (tools, resources, instructions) as
// stable JSON, so the Python and Node servers can be diffed for parity.
// Usage: node scripts/dump_server.mjs [--cwd DIR] -- <command> [args...]
// Extra env for the server (ANKI_CONNECT_URL, ANKI_AUTO_LAUNCH...) is
// inherited from this process.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function parseArgs(argv) {
  const sep = argv.indexOf("--");
  if (sep < 0 || sep === argv.length - 1) {
    throw new Error("usage: dump_server.mjs [--cwd DIR] -- <command> [args...]");
  }
  const opts = argv.slice(0, sep);
  const cwdAt = opts.indexOf("--cwd");
  return {
    cwd: cwdAt >= 0 ? opts[cwdAt + 1] : undefined,
    command: argv[sep + 1],
    args: argv.slice(sep + 2),
  };
}

// Keep only what clients see of a parameter; JSON-schema dialect fields
// ($schema, additionalProperties, anyOf-vs-type spellings) are noise.
function summariseParams(schema) {
  const props = schema?.properties ?? {};
  const out = {};
  for (const name of Object.keys(props).sort()) {
    const p = props[name];
    out[name] = {
      default: p.default,
      description: p.description,
      enum: p.enum ?? p.items?.enum,
    };
  }
  return { properties: out, required: [...(schema?.required ?? [])].sort() };
}

function summariseTool(t) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    input: summariseParams(t.inputSchema),
    output: t.outputSchema ? Object.keys(t.outputSchema.properties ?? {}) : null,
    annotations: t.annotations,
    _meta: t._meta,
  };
}

async function main() {
  const { cwd, command, args } = parseArgs(process.argv.slice(2));
  const transport = new StdioClientTransport({
    command, args, cwd, env: { ...process.env }, stderr: "ignore",
  });
  const client = new Client({ name: "parity-dump", version: "0" });
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map(summariseTool);
  const resources = (await client.listResources()).resources;
  const templates = (await client.listResourceTemplates()).resourceTemplates;
  const dump = {
    server: client.getServerVersion()?.name,
    instructions: client.getInstructions(),
    capabilities: client.getServerCapabilities(),
    tools,
    resources,
    resourceTemplates: templates,
  };
  process.stdout.write(`${JSON.stringify(dump, null, 2)}\n`);
  await client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
