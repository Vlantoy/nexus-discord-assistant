#!/usr/bin/env bash
# 5-second Muse AI hook: keeps NEXUS alive and wakes Muse ONLY when the user says "Bé ơi..."
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Ensure the NEXUS voice bot daemon is running
bash "$SCRIPT_DIR/watchdog.sh" >/dev/null 2>&1 || true

# Load MCP_PORT and MCP_AUTH_TOKEN from .env safely (without printing secrets)
MCP_PORT="3737"
MCP_AUTH_TOKEN=""
if [ -f "$PKG_DIR/.env" ]; then
  PORT_LINE="$(grep -E '^MCP_PORT=' "$PKG_DIR/.env" | tail -n 1 || true)"
  TOKEN_LINE="$(grep -E '^MCP_AUTH_TOKEN=' "$PKG_DIR/.env" | tail -n 1 || true)"
  [ -n "$PORT_LINE" ] && MCP_PORT="${PORT_LINE#MCP_PORT=}"
  [ -n "$TOKEN_LINE" ] && MCP_AUTH_TOKEN="${TOKEN_LINE#MCP_AUTH_TOKEN=}"
fi

URL="http://127.0.0.1:${MCP_PORT}/api/poll?wait=4"
TMP_BODY="$(mktemp)"
trap 'rm -f "$TMP_BODY"' EXIT

AUTH_ARGS=()
if [ -n "$MCP_AUTH_TOKEN" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${MCP_AUTH_TOKEN}")
fi

HTTP_CODE="$(curl -sS --max-time 6 -o "$TMP_BODY" -w "%{http_code}" "${AUTH_ARGS[@]}" "$URL" 2>/dev/null || echo "000")"

# Only print to stdout (waking Muse AI) when HTTP 200 has new "Bé ơi..." commands
if [ "$HTTP_CODE" = "200" ] && [ -s "$TMP_BODY" ]; then
  cat "$TMP_BODY"
fi
