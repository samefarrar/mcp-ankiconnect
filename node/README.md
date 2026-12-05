# mcp-ankiconnect server

The MCP server: TypeScript, bundled by esbuild into one file, `dist/server.js`,
which needs no `node_modules`. The Claude Code plugin runs it from the repo, and
`bundle/ankiconnect.mcpb` carries it as a Desktop Extension of server type
`node`, so the Claude app runs it on its own Node with nothing to install.

## Build, test, run

```sh
npm install
npm run typecheck
npm test                 # vitest; fakes AnkiConnect's HTTP layer, never launches Anki
npm start                # stdio server
../scripts/build_mcpb.sh # rebuilds dist/ and ../bundle/ankiconnect.mcpb
```

`dist/` is committed, because the plugin runs `dist/server.js` straight from
the repo. `dist/source-hash.txt` hashes `src/`, `package-lock.json` and
`ui/card_review.html`, and `test/plugin.test.ts` fails on a stale build or
bundle, a skills copy that has drifted, mismatched versions, or a skill that
names a tool the server does not register.

## Output formats

Result text, numbers and error strings were fixed by the server's first,
Python implementation, and the helpers in `src/pyjson.ts`, `src/pyfmt.ts` and
`src/pypath.ts` still print them that way (`2.0` for a float ease, `['a', 'b']`
for a list in an error). Skills and users' prompts may rely on this text, so
change it deliberately.

## Image occlusion

`preview_image_occlusion` (read-only) returns the image with removed labels
painted white and each tested box outlined and numbered by card, plus the
image's pixel size, so Claude can place boxes by eye and check them.
`add_image_occlusion` (additive), after the user approves the preview, paints
the removed labels out in a new PNG, stores it through `addNote`'s `picture`,
writes one `{{cN::image-occlusion:rect:...:oi=1}}<br>` mask per tested label
(same `group` = one card) and checks the card count. It needs Anki 23.10+.

Images are decoded in pure JavaScript: PNG (`pngjs`), JPEG (`jpeg-js`) and WebP
(`@jsquash/webp`, libwebp as wasm, embedded by esbuild's binary loader). JPEG
EXIF orientation is ignored. `search_notes` and `inspect_cards` show a native
Image Occlusion note's `Occlusion` field raw; the old add-on's notes collapse to
`[image-occlusion]`.

`test/fixtures/brain.png` is a generated stand-in with labels at fixed
positions, so the tests can check exact pixels. `node scripts/render_io_demo.mjs`
draws demo images (original, preview, a card's question and answer) from it.

## Behaviour worth knowing

- Every AnkiConnect request sends `"version": 6`.
- The client uses `node:http` with per-phase timeouts (connect 5 s, write 30 s,
  read 120 s of inactivity) rather than `fetch`, which has one deadline.
- A JSON float `webBindPort` (8765.0) is rejected only on Node 21+, which gives
  JSON.parse revivers the source text; Node 18-20 accept it.
- The streamable HTTP transport (`ANKI_MCP_TRANSPORT=http`) checks Host, Origin
  and Content-Type itself (400/421/403), not only the hostname.
