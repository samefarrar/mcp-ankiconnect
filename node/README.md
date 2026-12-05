# mcp-ankiconnect (Node port)

A TypeScript port of the Python MCP server in `../mcp_ankiconnect/`, built so
the Claude desktop app can run it as a `.mcpb` Desktop Extension of server
type `node` (the app ships Node), with no `uv` or Python to install.

**The Python server is the reference.** Tool names, parameters and defaults,
descriptions, annotations, `_meta`, result text, `SYSTEM_ERROR: ...` strings,
env vars (`ANKI_CONNECT_URL`, `ANKI_AUTO_LAUNCH`, `ANKI_TOOLS`,
`ANKI_DECISIONS_FILE`, ...), auto-launch, port detection, the MCP Apps review
page and the server instructions all follow it. When the Python changes,
regenerate the oracle and fix whatever the parity test reports:

```sh
cd .. && uv run python node/scripts/dump_python_spec.py   # writes test/fixtures/python-spec.json
```

`PORT_PLAN.md` explains the layout and conventions.

## Image occlusion (Node only)

Two tools the Python server does not have turn a labelled diagram into one
native Anki **Image Occlusion** note (Anki 23.10+):

- `preview_image_occlusion` (read-only) returns the image with removed labels
  painted white and each tested box outlined and numbered by card, plus the
  image's pixel size. Claude places boxes by eye in pixels, checks the
  preview and adjusts.
- `add_image_occlusion` (additive), after the user approves the preview,
  paints the removed labels white in a new PNG, stores it through `addNote`'s
  `picture`, writes one `{{cN::image-occlusion:rect:...:oi=1}}<br>` mask per
  tested label (same `group` = one card) and checks the card count.

Images are decoded in pure JavaScript, bundled into `dist/server.js`: PNG
(`pngjs`), JPEG (`jpeg-js`) and WebP (`@jsquash/webp`, libwebp compiled to
wasm, embedded by esbuild's binary loader). JPEG EXIF orientation is ignored.

For the same reason `search_notes` and `inspect_cards` show a native Image
Occlusion note's `Occlusion` field raw (Python collapses every Image Occlusion
note to `[image-occlusion]`; the old add-on's notes still collapse here).
`inspect_cards`' description keeps Python's wording. The parity test skips
the two Node-only tools; `test/fixtures/node-tools.json` lists every Node tool
for the repo's skill test.

`test/fixtures/brain.png` is a generated stand-in with labels at fixed
positions, so the tests can check exact pixels. `node scripts/render_io_demo.mjs`
draws the demo images (original, preview, and a card's question and answer as
Anki's reviewer draws them) from it; the README's demo needs an openly licensed
diagram in its place.

## Build, test, run

```sh
npm install
npm run typecheck
npm test                 # vitest; fakes AnkiConnect's HTTP layer, never launches Anki
npm run build            # dist/server.js (one file, no node_modules) + dist/ui/card_review.html
npm start                # stdio server
```

## Desktop Extension

```sh
../scripts/build_mcpb.sh  # -> node/dist and ../bundle/ankiconnect.mcpb
```

The bundle holds only `dist/`, `../mcpb/manifest.json` and the icon. The
manifest's `version` must equal `pyproject.toml`'s and `package.json`'s (tested).
`dist/` is committed, because the Claude Code plugin runs `dist/server.js`
straight from the repo; `dist/source-hash.txt` lets a test catch a stale build.

## Checking parity by hand

`scripts/dump_server.mjs` dumps what any stdio server advertises (tools,
resources, instructions, capabilities); `scripts/smoke_compare.mjs` calls a
fixed set of tools. Run each against both servers and diff:

```sh
export ANKI_AUTO_LAUNCH=false ANKI_CONNECT_URL=http://localhost:8998
node scripts/dump_server.mjs --cwd .. -- uv run mcp-ankiconnect > py.json
node scripts/dump_server.mjs -- node dist/server.js > node.json
diff py.json node.json
```

Known, accepted differences: capability flags the SDKs set themselves
(`listChanged`, `subscribe`, `experimental`), `isError: false` sent explicitly
by Python and omitted by Node, and the wording of unexpected-exception details
(a Python `TypeError` message versus a JavaScript one).

Also deliberate or approximate:

- Node sends `"version": 6` on every AnkiConnect request. Python's request
  model means to (its field defaults to 6) but `exclude_unset` drops it; the
  fix belongs in Python.
- The client uses `node:http` with httpx's per-phase timeouts (connect 5 s,
  write 30 s, read 120 s of inactivity) instead of `fetch`, which has only one
  deadline. Connection pooling is not reproduced (one connection per call).
- A JSON float `webBindPort` (8765.0) is rejected as in Python only on Node
  21+, which gives JSON.parse revivers the source text; Node 18-20 accept it.
- `ANKI_DECISIONS_FILE` is normalised like `PurePosixPath`; on Windows,
  `path.win32.normalize` stands in for `WindowsPath`.
- The HTTP transport checks Host, Origin and Content-Type itself, with
  Python's patterns and status codes (400/421/403), not the Node SDK's
  hostname-only check.
