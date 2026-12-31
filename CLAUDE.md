# mcp-ankiconnect

Lets Claude review, write and fix Anki cards. A TypeScript MCP server in `node/` that talks to the AnkiConnect add-on, plus skills that teach Claude to write and judge cards. It ships as a Claude Code plugin and as a Desktop Extension, so users install nothing else.

- **Checks**, from `node/`: `npm test`, `npm run typecheck`. A bug gets a failing test first.
- **Rebuild what ships:** `scripts/build_mcpb.sh` after a change to `node/src` or `node/ui`, `scripts/build_skills_plugin.sh` after one to `skills/`.
- **Release:** the version sits in five files (`.claude-plugin/plugin.json`, `node/package.json` and its lock, `node/src/version.ts`, `mcpb/manifest.json`, `plugins/ankiconnect-skills/.claude-plugin/plugin.json`). The GitHub Release must attach `bundle/ankiconnect.mcpb` under that name, because the README links to it.
- Strangers use this: no names, note IDs or local paths in `skills/`.
- **DON'T** give the plugin user settings: the Claude desktop app then refuses to start it.
- Tools return `SYSTEM_ERROR: ...` text and never throw to the client.
- AnkiConnect ignores `sort:` in searches, and `setSpecificValueOfCard` can fail silently: sort in code, and read cards back after writing.
- A test that reaches a closed port must pass `NO_LAUNCH`, or it opens Anki.
- Before changing the card review page, test it in the MCP Apps reference host.

Each module, and how the review page behaves in each app: `docs/agent-notes.md`.
