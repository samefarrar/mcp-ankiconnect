#!/usr/bin/env bash
# Refresh plugins/ankiconnect-skills from skills/ and pyproject's version.
# Why: in the Claude app the server comes from the .mcpb Desktop Extension
# (plugin servers cannot show MCP Apps pages), so the app needs a plugin with
# the skills and no server. A plugin installs from its own folder only, so it
# carries a copy; tests/test_plugin_packaging.py fails when the copy drifts.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/plugins/ankiconnect-skills"
rm -rf "$DEST/skills"
cp -R "$ROOT/skills" "$DEST/skills"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/pyproject.toml" | head -1)"
python3 - "$DEST/.claude-plugin/plugin.json" "$VERSION" <<'PY'
import json, sys
path, version = sys.argv[1], sys.argv[2]
manifest = json.load(open(path))
manifest["version"] = version
json.dump(manifest, open(path, "w"), indent=2)
open(path, "a").write("\n")
PY
echo "skills plugin refreshed at $VERSION"
