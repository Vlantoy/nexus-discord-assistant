#!/usr/bin/env bash
# Helper for Muse AI (running in the same cloud sandbox) to reply to Discord #trợ-lý-ai AND speak via Google TTS.
# Usage: bash scripts/reply.sh "Nội dung trả lời ngắn gọn bằng tiếng Việt"
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: bash scripts/reply.sh \"<message text>\"" >&2
  exit 1
fi

MESSAGE="$*"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

MCP_PORT="3737"
MCP_AUTH_TOKEN=""
if [ -f "$PKG_DIR/.env" ]; then
  PORT_LINE="$(grep -E '^MCP_PORT=' "$PKG_DIR/.env" | tail -n 1 || true)"
  TOKEN_LINE="$(grep -E '^MCP_AUTH_TOKEN=' "$PKG_DIR/.env" | tail -n 1 || true)"
  [ -n "$PORT_LINE" ] && MCP_PORT="${PORT_LINE#MCP_PORT=}"
  [ -n "$TOKEN_LINE" ] && MCP_AUTH_TOKEN="${TOKEN_LINE#MCP_AUTH_TOKEN=}"
fi

PAYLOAD="$(node -e '
const msg = process.argv[1];
console.log(JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: {
    name: "nexus_send_message",
    arguments: { content: msg, speak: true }
  }
}));
' "$MESSAGE")"

AUTH_ARGS=()
if [ -n "$MCP_AUTH_TOKEN" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${MCP_AUTH_TOKEN}")
fi

curl -fsS --max-time 15 \
  -X POST "http://127.0.0.1:${MCP_PORT}/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  "${AUTH_ARGS[@]}" \
  -d "$PAYLOAD"
echo ""
