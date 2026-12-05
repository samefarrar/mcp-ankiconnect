#!/usr/bin/env bash
# Build bundle/ankiconnect.mcpb: MCPB manifest 0.3, server type "node".
# Why: the Claude desktop app ships Node, so this Desktop Extension needs
# nothing installed. It holds only the esbuild bundle (node/dist/server.js,
# which needs no node_modules), the review page, the manifest and the icon.
# Run after any change under node/src or mcp_ankiconnect/ui.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
(cd "$ROOT/node" && npm run --silent build)
cp "$ROOT"/mcpb/manifest.json "$STAGE"/
cp "$ROOT"/.claude-plugin/icon.png "$STAGE"/icon.png
mkdir -p "$STAGE"/dist/ui
cp "$ROOT"/node/dist/server.js "$STAGE"/dist/
cp "$ROOT"/node/dist/ui/card_review.html "$STAGE"/dist/ui/
MCPB="npx -y @anthropic-ai/mcpb@2.1.2"
$MCPB validate "$STAGE/manifest.json"
mkdir -p "$ROOT/bundle"
$MCPB pack "$STAGE" "$ROOT/bundle/ankiconnect.mcpb"
