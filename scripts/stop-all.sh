#!/usr/bin/env bash
# Stops the services started by scripts/start-all.sh (PIDs in .run/).
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR=.run
if [ -d "$RUN_DIR" ]; then
  for pidfile in "$RUN_DIR"/*.pid; do
    [ -e "$pidfile" ] || continue
    pid="$(cat "$pidfile")"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  done
fi
echo "stop-all: done"
