#!/usr/bin/env bash
# Refresh plugins/ankiconnect-skills from skills/ and the server's version.
# Why: in the Claude app the server comes from the .mcpb Desktop Extension
# (plugin servers cannot show MCP Apps pages), so the app needs a plugin with
# the skills and no server. A plugin installs from its own folder only, so it
# carries a copy; node/test/plugin.test.ts fails when the copy drifts.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/plugins/ankiconnect-skills"
rm -rf "$DEST/skills"
cp -R "$ROOT/skills" "$DEST/skills"
VERSION="$(node -p "require('$ROOT/node/package.json').version")"
node -e '
const fs = require("fs");
const [path, version] = process.argv.slice(1);
const manifest = JSON.parse(fs.readFileSync(path, "utf8"));
manifest.version = version;
fs.writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
' "$DEST/.claude-plugin/plugin.json" "$VERSION"
echo "skills plugin refreshed at $VERSION"
