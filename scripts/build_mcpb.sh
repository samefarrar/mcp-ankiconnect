#!/usr/bin/env bash
# Build bundle/ankiconnect.mcpb (MCPB manifest 0.3, type "python", launched with uv).
# Why: a .mcpb is how Claude documents local stdio MCP Apps; a plugin can point
# its server at this file instead of a command. Run after any server change.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp "$ROOT"/mcpb/manifest.json "$ROOT"/mcpb/server.py "$STAGE"/
cp "$ROOT"/pyproject.toml "$ROOT"/uv.lock "$ROOT"/README.md "$STAGE"/
cp "$ROOT"/.claude-plugin/icon.png "$STAGE"/icon.png
cp -R "$ROOT"/mcp_ankiconnect "$STAGE"/
find "$STAGE" -name __pycache__ -type d -prune -exec rm -rf {} +
MCPB="npx -y @anthropic-ai/mcpb@2.1.2"
$MCPB validate "$STAGE/manifest.json"
mkdir -p "$ROOT/bundle"
$MCPB pack "$STAGE" "$ROOT/bundle/ankiconnect.mcpb"
