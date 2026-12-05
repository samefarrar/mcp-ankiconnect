# Node port of mcp-ankiconnect: plan and conventions

Goal: a `.mcpb` Desktop Extension of server type `node` (the Claude desktop app
ships Node), so users no longer need `uv`. The Python package in
`../mcp_ankiconnect/` is the specification. Same tool names, parameter names
and defaults, descriptions, annotations, `_meta`, result text and shape,
`SYSTEM_ERROR: ...` strings, env vars, auto-launch, port detection, MCP Apps
page, server instructions and the `anki://docs/search-syntax` resource.

Rules for every porter:

- Touch only your own module(s) and your own test files. If you need
  something in the shared core, say so in your report rather than editing it.
- Never modify anything outside `node/`. Do not commit or push.
- `npm run typecheck` and `npm test` must pass when you finish.
- Tests must never launch Anki and never touch the network (see Testing).

## Layout

| File | Python | What it is |
| --- | --- | --- |
| `src/index.ts` | `main.py` | stdio entry; `ANKI_MCP_TRANSPORT=http` serves streamable HTTP |
| `src/server.ts` | FastMCP setup | `createServer()`: McpServer + instructions + resource + every module's `register` + `applyToolMode` |
| `src/tool.ts` | `@mcp.tool` + `get_anki_client` | **the seam**: `ToolContext`, `defineTool`, `optional` |
| `src/errors.ts` | `handle_anki_connection_error`, `_run_tool`, `with_notes` | wrapper, SYSTEM_ERROR texts, launch NOTE prepending |
| `src/exceptions.ts` | exception classes | `AnkiConnectionError`, `AnkiLaunchError`, `ValueError` |
| `src/client.ts` | `ankiconnect_client.py` | fetch client, retry, every typed method, `AnkiRow` |
| `src/launcher.ts` | `launcher.py` | `AnkiLauncher.recover`, `captureNotes`, `recordNote` |
| `src/ankiconnectUrl.ts` | `ankiconnect_url.py` | `resolveAnkiConnectUrl` |
| `src/config.ts` | `config.py` | constants; `ankiDayRolloverHour()` is a function (tests stub env) |
| `src/annotations.ts` | presets in `server.py` | `READ_ONLY`, `ADDITIVE`, `EDIT`, `DESTRUCTIVE`, `NETWORK` |
| `src/toolMode.ts` | `main.apply_tool_mode`, `ASK_TIER` | `ANKI_TOOLS` filtering |
| `src/format.ts` | shared private helpers of `server.py` | see Helpers |
| `src/pyjson.ts` | `json.dumps` | Python-identical JSON text |
| `src/prompts.ts` | `server_prompts.py` | the four strings (done; parity-tested) |
| `src/version.ts` | `pyproject.toml` version | kept equal (tested) |
| `src/tools/core.ts` | tools in `server.py` | **to port** |
| `src/tools/edit.ts` | `edit_tools.py` | **to port** |
| `src/tools/collection.ts` | `collection_tools.py` | **to port** |
| `src/tools/app.ts` | `app_tools.py` + `ui/card_review.html` | **to port** |
| `scripts/build.mjs` | `scripts/build_mcpb.sh` (partly) | esbuild: `dist/server.js` (no node_modules needed) + `dist/ui/card_review.html` |
| `scripts/dump_python_spec.py` | | writes `test/fixtures/python-spec.json`, the parity oracle |

## The seam

Each module exports `register(server: McpServer, ctx: ToolContext): void`.
`server.ts` already imports and calls all of them, in Python's `tools/list`
order (core, app, collection, edit), then applies `ANKI_TOOLS`. Use `server`
for resources (`app.ts`'s `ui://` page); register every tool with
`defineTool(ctx, ...)`, never `server.registerTool` directly, because
`defineTool`:

- wraps the handler in `handleAnkiConnectionError` (every exception becomes
  the same `SYSTEM_ERROR: ...` text as Python; a launch NOTE is prepended);
- adds `outputSchema {result: string}` and `structuredContent {result}` for
  string results, as FastMCP does for `-> str` tools (pass
  `structuredOutput: false` for `retrieve_media_file` and `open_card_review`,
  which Python declares without one; the parity test checks this);
- JSON-decodes string arguments sent for non-string parameters, as FastMCP
  does;
- records the tool in `ctx.tools` so `applyToolMode` can remove it.

```ts
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod";

import { READ_ONLY } from "../annotations.js";
import { defineTool, optional, type ToolContext } from "../tool.js";

export function register(_server: McpServer, ctx: ToolContext): void {
  defineTool(ctx, "num_cards_due_today", {
    description: "...copied verbatim from python-spec.json...",
    annotations: READ_ONLY,
    inputSchema: { deck: optional(z.string()) },
  }, async ({ deck }) => {
    const anki = ctx.anki(); // one client per call, like `async with get_anki_client()`
    const ids = await anki.findCards("is:due -is:suspended");
    return `There are ${ids.length} cards due today across all decks.`;
  });
}
```

Handler return values (`ToolReturn` in `errors.ts`): a `string` (almost every
tool), an `ImageReturn` `{type: "image", data, mimeType}` (retrieve_media_file),
or a full `CallToolResult` (open_card_review). Never throw on purpose to
report a user error the Python returns as a string; return the string. Throw
`ValueError` (from `exceptions.ts`) exactly where Python raises `ValueError`
inside a tool, so the wrapper produces the same text.

`ctx.server.server.getClientCapabilities()?.extensions` and
`getClientVersion()?.name` replace Python's `session.client_params` for
`host_page_support`.

## Conventions

- **Descriptions**: copy each tool's `description` from
  `test/fixtures/python-spec.json` (JSON-escaped, exact), not from the source,
  so dedent/whitespace match. Same for parameter `description`s.
- **Parameters** keep Python's snake_case names. Mapping:
  `X | None = None` -> `optional(schema)`; default -> `.default(v)`;
  `Literal[...]` -> `z.enum([...])`; `int` -> `z.number().int()`;
  `Field(ge=1)` -> `.min(1)`; `Field(description=...)` -> `.describe(...)`;
  `Field(pattern=...)` -> `.regex(/.../)`; `dict[str, str]` ->
  `z.record(z.string(), z.string())`; a TypedDict -> `z.object({...})` with
  `NotRequired` keys `.optional()`.
- **Result JSON**: where Python returns `json.dumps(x, ...)`, return
  `pyJsonDumps(x, {indent, ensureAscii})` with the same arguments (Python's
  default `ensure_ascii=True` is also ours). Wrap values that are floats in
  Python with `pyFloat()` (`2.0`, not `2`), e.g. `pyFloat(ease(card))`. For
  dicts keyed by IDs build a `Map`, since JS objects reorder integer keys.
  `JSON.stringify` is wrong almost everywhere a result is returned.
- **f-string numbers**: `f"{x:.0f}"` -> `x.toFixed(0)`; a Python float in an
  f-string prints `2.0` -> use `pyFloatRepr(x)`.
- **AnkiConnect rows** are `AnkiRow` (loose `Record<string, any>`); mirror
  Python's `.get(k, default)` with `?? default`, and `.get(k)` with `?? null`
  where it reaches JSON (absent keys must print `null`, not vanish).
- **Logging**: `console.error` only (stdout is the MCP stream).
- **Env vars** are read at call time from `process.env` (tests use
  `vi.stubEnv`; `vitest.config.ts` unstubs after each test).
- Keep functions small, comment the why, 88-ish columns, no new runtime deps.

## Helpers (where to find them)

In `src/format.ts` (shared by several modules; already ported and tested):
`deckClause` (`_deck_clause`), `ease` (`_ease`), `cardHeader`
(`_card_header`), `cleanFieldHtml` (`_clean_field_html`),
`isImageOcclusionModel`, `formatNoteClean` (`_format_note_clean`),
`frontPreview` (`_front_preview`), `processFieldContent`
(`_process_field_content`), `buildNotePayload` (`_build_note_payload`).

In `src/config.ts`: `EXCLUDE_STRINGS`, `MAX_FUTURE_DAYS`, `RATING_TO_EASE`,
`DEFAULT_REVIEW_LIMIT`, `MAX_BATCH_NOTES`, `MAX_STRUGGLING_SCAN`,
`ankiDayRolloverHour()`.

In `src/prompts.ts`: `CLAUDE_REVIEW_INSTRUCTIONS`, `FLASHCARD_GUIDELINES`,
`SERVER_INSTRUCTIONS`, `SEARCH_SYNTAX_GUIDE`.

Helpers used by one module only are ported into that module (listed below).
If a second module needs one, ask for it to move into `format.ts`.

Client method names are camelCase of Python's (`find_cards` -> `findCards`,
`set_card_values` -> `setCardValues` taking a `Map<cardId, {key: value}>`,
`add_notes_each` -> `addNotesEach`, `store_media_file` -> `storeMediaFile({filename, data, url, path})`).

## Modules to port

### `src/tools/core.ts` (server.py)

Tools: `num_cards_due_today`, `list_decks_and_notes`, `get_examples`,
`fetch_due_cards_for_review`, `submit_reviews`, `add_note`,
`store_media_file`, `search_notes`.

Private helpers to port here: `_find_due_card_ids`, `_build_example_query`,
`_format_example_notes`, `_format_search_results`, `_format_search_previews`,
`_format_cards_for_llm`.

Python tests: `tests/test_server.py` -> `test/core.test.ts` (all tests except
`test__process_field_content`, already in `test/format.test.ts`).
`get_examples` uses `random`: inject or stub it (`vi.spyOn(Math, "random")`)
the way the Python tests patch `random`.

### `src/tools/edit.ts` (edit_tools.py)

Tools: `inspect_cards`, `update_note_fields`, `update_note_tags`,
`set_suspended`, `change_deck`, `reschedule_cards`, `set_card_flag`,
`copy_scheduling`.

Private helpers: `_QUEUE_LABELS`, `_queue_label`, `_format_review_entry`,
`_by_id`, `_flag_result`, `_resolve_source`, `_sched_result`,
`_copy_scheduling_arg_error`, the flag name/number map (`FlagName`).

Python tests: `tests/test_edit_tools.py` -> `test/edit.test.ts`;
`tests/test_card_state_tools.py` -> `test/cardState.test.ts`;
`tests/test_remote_mode.py::test_reschedule_journals_the_old_cards` (tool level).

### `src/tools/collection.ts` (collection_tools.py)

Tools: `add_notes`, `delete_notes`, `list_tags`, `create_deck`, `sync`,
`get_review_stats`, `find_struggling_cards`, `retrieve_media_file`
(`structuredOutput: false`; returns `ImageReturn` or a string),
`get_gui_context`.

Private helpers: `_IMAGE_FORMATS`, `NoteSpec` (zod object), `_missing_note_keys`,
`_streak`, `_anki_today`, `_summarise_review_days`, `_struggling_entry`,
`_struggling_query`, `_scan_ids`, `_format_gui_card`, the sync-cooldown state
(`ANKI_SYNC_COOLDOWN`, module-level like Python's). Dates: Python uses local
time and `date`; build `YYYY-MM-DD` strings from local fields, not
`toISOString()` (UTC).

Python tests: `tests/test_collection_tools.py` -> `test/collection.test.ts`
(`test_every_tool_declares_annotations` is covered by `test/parity.test.ts`);
`tests/test_remote_mode.py::test_sync_cooldown_skips_a_second_sync`.

### `src/tools/app.ts` (app_tools.py + ui/card_review.html)

Tools: `open_card_review` (`structuredOutput: false`, returns a
`CallToolResult`, `_meta` exactly as in the fixture),
`record_card_decisions` (app-only `_meta: {ui: {visibility: ["app"]}}`).
Resource: `ui://ankiconnect/card-review.html` via
`server.registerResource("card-review", CARD_REVIEW_URI, {title, description,
mimeType: "text/html;profile=mcp-app", _meta}, ...)`; the parity test compares
it with the fixture once it exists.

Constants/helpers: `APP_MIME_TYPE`, `CARD_REVIEW_URI`, `UI_EXTENSION`,
`DEFAULT_DECISIONS_FILE` (`~/.mcp-ankiconnect/decisions.jsonl`),
`MAX_REVIEW_NOTES`, `Verdict`/`_VERDICTS`, `STAGES`, `_decisions_path`
(`ANKI_DECISIONS_FILE`, `~` expanded), `log_ui_event` (`ui-events.jsonl`
beside the decisions log), `_error`, `_summary`, `host_page_support`.

The page: read it from disk at request time. Bundled, it is
`dist/ui/card_review.html` beside `dist/server.js` (`scripts/build.mjs`
copies it); in tests it is
`../mcp_ankiconnect/ui/card_review.html` relative to `node/`. Resolve from
`import.meta.url`, trying the bundle location first. Do not copy the HTML into
`node/`: the Python package's file stays the one source.

Python tests: `tests/test_app_tools.py` -> `test/app.test.ts`. Use
`connectServer(anki, {clientCapabilities: {extensions: {...}}, clientName})`
for the page-support cases, and point `ANKI_DECISIONS_FILE` at a temp dir.

### Already ported with the core

`tests/test_ankiconnect_client.py` + `tests/test_timeouts.py` ->
`test/client.test.ts`; `tests/test_launcher.py` -> `test/launcher.test.ts`;
`tests/test_ankiconnect_url.py` -> `test/ankiconnectUrl.test.ts`;
`tests/test_formatting.py` -> `test/format.test.ts`;
`tests/test_server_prompts.py` -> `test/prompts.test.ts`;
`tests/test_remote_mode.py` (tool modes, API key, field-edit journal) ->
`test/toolMode.test.ts`, `test/client.test.ts`. Not ported:
`tests/test_plugin_packaging.py` (belongs to the `.mcpb` packaging step).

## Testing

- `test/helpers.ts`:
  - `fakeAnki({action: result | (params) => result})` fakes AnkiConnect's
    HTTP layer (the Python tests mock `AnkiConnectClient.invoke`). `multi`
    is answered by running each sub-action's handler. Throw `ankiError(msg)`
    for an AnkiConnect `{error}` reply, `refused()` / `timedOut()` for
    connection failures. A missing handler fails the test loudly. Assert on
    `anki.calls` / `anki.callsOf("findCards")` (`{action, params}`) where
    Python asserts `invoke.assert_called_with(...)`.
  - `connectServer(anki, options)` builds the real server over an in-memory
    transport with a non-launching fake launcher and no retry sleeps, and
    returns `{client, ctx, anki, call, text}`. `text(name, args)` returns the
    first text block, i.e. what the Python tool function returned.
- Never construct a server or client without a fake `fetch` and launcher.
  As a safety net `spawnDetached` throws under vitest.
- `test/parity.test.ts` checks every registered tool against the fixture
  (description, annotations, `_meta`, outputSchema presence, parameter names,
  required, defaults, enums, patterns, bounds, types) and skips the ones not
  ported yet. When every tool is in, it also checks tool order and resources.
- If the Python changes: `uv run python node/scripts/dump_python_spec.py` from
  the repo root, then fix whatever the parity test reports.

## Packaging and parity (done)

- `mcpb/manifest.json` (server type `node`, `entry_point: dist/server.js`) and
  `scripts/build_mcpb.sh` -> `../bundle/ankiconnect-node.mcpb`;
  `test/packaging.test.ts` keeps it in step with the Python manifest.
- `scripts/dump_server.mjs` and `scripts/smoke_compare.mjs` diff the two
  servers over stdio (see README.md).
- Still to do: an end-to-end run of `dist/server.js` against a real Anki.
