// Call a fixed set of tools on an MCP server over stdio and print the
// results as JSON, so the Python and Node servers' outputs can be diffed.
// Usage: node scripts/smoke_compare.mjs [--cwd DIR] -- <command> [args...]
// Point the server at a fake AnkiConnect with ANKI_CONNECT_URL, and set
// ANKI_AUTO_LAUNCH=false and ANKI_DECISIONS_FILE (a temp path).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const CALLS = [
  ["num_cards_due_today", {}],
  ["num_cards_due_today", { deck: "Paeds" }],
  ["search_notes", { query: "tag:leech" }],
  ["inspect_cards", { note_ids: [101] }],
  ["inspect_cards", {}],
  ["find_struggling_cards", {}],
  ["open_card_review", { note_ids: [101, 102, 103, 104, 999], stage: "triage" }],
  ["open_card_review", { note_ids: [101], stage: "approval", context: { 101: "why" } }],
  ["open_card_review", { note_ids: [], stage: "triage" }],
  ["record_card_decisions", {
    decisions: [
      { note_id: 101, decision: "bad", comment: "too long" },
      { note_id: 102, decision: "ok" },
      { note_id: 103, decision: "skip" },
    ],
  }],
];

function parseArgs(argv) {
  const sep = argv.indexOf("--");
  const opts = argv.slice(0, sep);
  const cwdAt = opts.indexOf("--cwd");
  return {
    cwd: cwdAt >= 0 ? opts[cwdAt + 1] : undefined,
    command: argv[sep + 1],
    args: argv.slice(sep + 2),
  };
}

async function main() {
  const { cwd, command, args } = parseArgs(process.argv.slice(2));
  const transport = new StdioClientTransport({
    command, args, cwd, env: { ...process.env }, stderr: "ignore",
  });
  const client = new Client({ name: "smoke", version: "0" });
  await client.connect(transport);
  const out = [];
  for (const [name, args] of CALLS) {
    const res = await client.callTool({ name, arguments: args });
    out.push({ name, args, result: res });
  }
  const page = await client.readResource({ uri: "ui://ankiconnect/card-review.html" });
  out.push({
    resource: "ui://ankiconnect/card-review.html",
    contents: page.contents.map((c) => ({ ...c, text: `${c.text?.length} chars` })),
  });
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  await client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
