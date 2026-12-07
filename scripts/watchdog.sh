#!/usr/bin/env bash
# Keeps NEXUS Discord Voice & MCP server running in the background on Linux / Muse Cloud.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_DIR="$PKG_DIR/data"
PID_FILE="$DATA_DIR/nexus.pid"
LOG_FILE="$DATA_DIR/nexus.log"

mkdir -p "$DATA_DIR"

if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    exit 0
  fi
fi

if [ ! -f "$PKG_DIR/.env" ]; then
  echo "[watchdog] Missing $PKG_DIR/.env — cannot start NEXUS." >&2
  exit 1
fi

cd "$PKG_DIR"
nohup node src/index.js >> "$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"
