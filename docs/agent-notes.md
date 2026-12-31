# Notes for agents

Detail that used to load in every session through CLAUDE.md, as it stood on 31 December 2026. Read the part about what you are changing, and check it against the code: the code wins.


A TypeScript MCP server (in `node/`) that bridges Claude with Anki via the AnkiConnect add-on
(HTTP on `localhost:8765`), plus the skills that teach Claude to write, judge and redesign cards.
The Claude Code plugin runs `node/dist/server.js`; the Claude app runs the same build from the
`bundle/ankiconnect.mcpb` Desktop Extension. Users install neither Python nor uv. Paths below are
under `node/` unless they start at the repo root.

### Architecture

- `src/index.ts` — entry point: stdio by default, streamable HTTP with `ANKI_MCP_TRANSPORT=http`
  (`ANKI_MCP_HOST`, `ANKI_MCP_PORT`, `ANKI_MCP_ALLOWED_HOSTS`; checks in `src/httpSecurity.ts`).
  `src/toolMode.ts` filters tools by `ANKI_TOOLS` (`safe` drops only `delete_notes`, by name in
  `ASK_TIER`, because several allowed tools carry the destructive annotation). Remote use:
  `ANKI_CONNECT_API_KEY`, `ANKI_WRITE_LOG` (old state journal), `ANKI_SYNC_COOLDOWN`.
- `src/server.ts` — creates the server and registers each module under `src/tools`.
- `src/tool.ts` + `src/errors.ts` — `defineTool` and the wrapper every tool runs in, which turns
  exceptions into `SYSTEM_ERROR: ...` strings the model can act on. Tools return strings; they do
  not throw to the client. Every tool takes an annotation preset from `src/annotations.ts`
  (`READ_ONLY`/`ADDITIVE`/`EDIT`/`DESTRUCTIVE`/`NETWORK`).
- `src/tools/core.ts` (+ `coreDescriptions.ts`) — due counts, decks, examples, reviews, adding
  notes, media, search.
- `src/tools/edit.ts` — inspect/edit tools on existing notes and cards, including flags and scheduling transfer. Writes via `setSpecificValueOfCard` can no-op silently, so those tools re-read cards and report per-card status.
- `src/tools/collection.ts` — batch add, delete, tags, decks, sync, review stats, media read-back,
  GUI context.
- `src/tools/occlusion.ts` + `src/image.ts` + `src/webp.ts` — `preview_image_occlusion` and
  `add_image_occlusion`: native Anki Image Occlusion notes, with removed labels painted out of the
  image (see `README.md` in `node/`).
- `src/client.ts` — the AnkiConnect client (`node:http`, retries, per-phase timeouts), one typed
  method per action.
- `src/launcher.ts` — opens Anki in the background when AnkiConnect refuses the connection. Its one entry point, `recover`, is called by the client on a refused connection only (never on timeouts); it holds the per-platform command, polling of `version`, a single-flight queue and a 60 s backoff after a failed launch. A launch records a NOTE line that the tool wrapper in `src/errors.ts` prepends to the tool result (a `note` key for dicts; images unchanged). Before launching, it asks `ankiConnectProblem()` (in `src/ankiconnectUrl.ts`) whether Anki's `addons21` folder shows AnkiConnect missing or disabled, and if so fails at once with the install or enable steps; no `addons21` means "cannot tell". Env: `ANKI_AUTO_LAUNCH`, `ANKI_APP_PATH`, `ANKI_LAUNCH_TIMEOUT`.
- `src/ankiconnectUrl.ts` + `src/config.ts` — resolves `ANKI_CONNECT_URL` at import: an explicit value wins; blank or an unexpanded `${user_config…}` means read `webBindAddress`/`webBindPort` from the AnkiConnect add-on's `config.json` merged with `meta.json` ["config"] under Anki's base folder (`ANKI_BASE` override); else `http://localhost:8765`. Exists because the plugin cannot ask for settings (see below).
- `src/prompts.ts` — long-form prompts (review instructions, flashcard guidelines, server
  instructions, search-syntax guide).
- `src/pyjson.ts`, `src/pyfmt.ts`, `src/pypath.ts` — print results the way the server's first,
  Python implementation did (`2.0` for a float, `['a', 'b']` in errors). Change that text
  deliberately: skills and prompts may rely on it.
- `src/tools/app.ts` + `ui/card_review.html` — MCP Apps: `open_card_review` links a `ui://` page that hosts supporting MCP Apps (Claude Desktop, claude.ai; not the Claude Code CLI) render; one card at a time, with per-`stage` buttons (`triage`: Redesign/Keep/Suspend → `bad`/`ok`/`suspend`, Claude suggesting suspend from the user's context; `approval`: Apply/Rework/Keep original → `approve`/`rework`/`keep_original`; a note left undecided means later, so there is no Skip; never `reject`, which once meant opposite things at the two stages), styled as quiet neubrutalism (sharp corners, 1.5-2px outlines and a 3-4px hard offset shadow, all in the host's own theme colours; colour only for meaning: soft red/green decisions, amber cloze gaps; Space Grotesk only on the title and buttons) and sized to Claude's widget checklist (≤500px inline — fields clamp, primary 6 lines, secondary 2 — 44px targets, transparent body); the resource's `_meta.ui` declares the Google Fonts origins for Space Grotesk (system fallback) and `prefersBorder: false`; its buttons call the app-only `record_card_decisions`, which appends to a JSONL log (`ANKI_DECISIONS_FILE`) and never writes to Anki. `open_card_review` returns a `CallToolResult`: a one-line text for the model (the notes too when the host did not announce support) and `structuredContent` for the page. `page_supported` comes from the `io.modelcontextprotocol/ui` extension the client announced at initialize, and is only a hint: the official reference host renders without announcing, Cowork announced and drew nothing. Every page fetch, review and submit is appended to `ui-events.jsonl` beside the decisions log. `ui/message` content must be an array of blocks (the SDK schema; the spec's example is out of date). Card text is rendered with `textContent` only. Before changing the page, test it in the official reference host (`ext-apps/examples/basic-host`): serve this server over streamable HTTP on :3001 with a CORS wrapper, then drive it with Playwright.
- `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json` — the repo is also the Claude Code plugin `ankiconnect` and its own marketplace. `.mcp.json` declares no `userConfig`, because the Claude desktop app refuses to start a plugin server that needs user settings (`user_config_unsupported`); the server detects the port and defaults auto-launch on instead, and `test/plugin.test.ts` keeps it that way. Bump `version` in `.claude-plugin/plugin.json`, `node/package.json` (and its lock), `node/src/version.ts`, `mcpb/manifest.json` and `plugins/ankiconnect-skills/.claude-plugin/plugin.json` with every release, or `/plugin update` will not fetch it. Each release's GitHub Release must attach `bundle/ankiconnect.mcpb` under exactly that name: the README downloads it from `releases/latest/download/ankiconnect.mcpb`.
- `mcpb/manifest.json` (manifest 0.3, server type `node`, `node ${__dirname}/dist/server.js`) + `scripts/build_mcpb.sh` → `node/dist` and `bundle/ankiconnect.mcpb`, the Desktop Extension; `test/plugin.test.ts` fails on a stale bundle.
- `plugins/ankiconnect-skills/` — the same skills with no server, for the Claude app, where the server is the `.mcpb` Desktop Extension (plugin servers can't show MCP Apps pages: the app fetches `ui://` through its own `claude-ai` connection, which reaches Settings and extension servers only). Its `skills/` is a copy: run `scripts/build_skills_plugin.sh` after editing `skills/`; `test/plugin.test.ts` fails on drift. Overlays should name skills bare (`card-judgement`), never plugin-qualified, so either plugin satisfies them.
- `skills/` — generic plugin skills: `card-writing`, `card-judgement`, `due-card-redesign`, and one per roundabout workflow, `filtered-deck` (AnkiConnect cannot create filtered decks: tag the chosen notes, hand over the search) and `image-occlusion`. Keep them free of personal data (names, note IDs, local paths); personal rules live in a user's own overlay plugin. `test/plugin.test.ts` fails if a skill names a tool the server does not register, so rename tools and skills together.

### Tools exposed

`num_cards_due_today`, `list_decks_and_notes`, `get_examples`, `fetch_due_cards_for_review`,
`submit_reviews`, `add_note`, `add_notes`, `store_media_file`, `retrieve_media_file`,
`search_notes`, `inspect_cards`, `update_note_fields`, `update_note_tags`, `set_suspended`,
`change_deck`, `reschedule_cards`, `set_card_flag`, `copy_scheduling`, `delete_notes`, `list_tags`,
`create_deck`, `sync`, `get_review_stats`, `find_struggling_cards`, `get_gui_context`,
`open_card_review`, `record_card_decisions` (app-only), `preview_image_occlusion`,
`add_image_occlusion`. Resource: `anki://docs/search-syntax`.

### Run / debug

All from `node/`:

- Tests: `npm test` (vitest). One file: `npx vitest run test/app.test.ts`.
- Types: `npm run typecheck`.
- Rebuild `dist/` and the bundle: `../scripts/build_mcpb.sh`, after any change to `src/` or `ui/`.
- Refresh the skills plugin: `../scripts/build_skills_plugin.sh`, after any change to `skills/`.
- Run: `npm start` (stdio). By hand: `npx @modelcontextprotocol/inspector node dist/server.js`.

Anki must be running with the AnkiConnect add-on (id `2055492159`) listening on `localhost:8765`
for any integration smoke test; unit tests fake AnkiConnect's HTTP layer (`fakeAnki` in
`test/helpers.ts`).

### Gotchas

- **AnkiConnect `findNotes` does NOT support `sort:` directives** — they are a browser-UI feature only. Do ordering/sampling in code after the result returns (see `get_examples` in `src/tools/core.ts`).
- **Image attachments**: prefer the `path` parameter (absolute file path) over `data` (base64) when the user shares a local file — AnkiConnect reads from disk faster and avoids large payloads. Source priority in AnkiConnect: `data > path > url`.
- **Auto-launch is on by default.** A refused connection to a local AnkiConnect makes the server open Anki (`open -g -a Anki` on macOS, a detached `anki` on Linux). Tests that let a real client hit a closed port must pass a fake launcher (`NO_LAUNCH` in `test/helpers.ts`), or they will try to start Anki. A launch that times out is usually Anki's profile picker or a missing add-on.
- **macOS AppSleep** can slow AnkiConnect dramatically; the workaround is in `README.md`.
- **Reference docs stay online.** Do not commit standalone Anki-Connect API or MCP spec dumps to the repo — link out instead.

### Code Style
- TypeScript, strict; `npm run typecheck` clean.
- Functions must be small and focused.
- Error handling: catch specific errors; tools report failures as `SYSTEM_ERROR` strings.
- Document functions with comments that give the "why", not just the "what".
- Program in the spirit of A Philosophy of Software Design by John Ousterhout.
- YOU MUST add regression tests when you encounter a bug. This should be the first thing you do
  when you are told about a bug.

### Testing notes

- TDD: start with failing tests, then implement.
- Tests live in `node/test/`; they fake AnkiConnect rather than mock the client.
