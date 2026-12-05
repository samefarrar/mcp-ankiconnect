#!/usr/bin/env bash
# Build bundle/ankiconnect-node.mcpb: MCPB manifest 0.3, server type "node".
# Why: the Claude desktop app ships Node, so this Desktop Extension needs no
# uv or Python. It holds only the esbuild bundle (dist/server.js, which needs
# no node_modules), the review page (dist/ui/), the manifest and the icon.
set -euo pipefail
NODE_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$NODE_ROOT/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
(cd "$NODE_ROOT" && npm run build)
cp "$NODE_ROOT"/mcpb/manifest.json "$STAGE"/
cp "$ROOT"/.claude-plugin/icon.png "$STAGE"/icon.png
cp -R "$NODE_ROOT"/dist "$STAGE"/dist
MCPB="npx -y @anthropic-ai/mcpb@2.1.2"
$MCPB validate "$STAGE/manifest.json"
mkdir -p "$ROOT/bundle"
$MCPB pack "$STAGE" "$ROOT/bundle/ankiconnect-node.mcpb"
