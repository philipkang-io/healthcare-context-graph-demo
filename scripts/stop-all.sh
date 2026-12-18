#!/usr/bin/env bash
# Stops the services started by scripts/start-all.sh (PIDs in .run/).
# Only signals a PID whose command line contains
# services/<name>/src/server.js; otherwise skips it and removes the
# (stale) PID file.
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR=.run
if [ -d "$RUN_DIR" ]; then
  for pidfile in "$RUN_DIR"/*.pid; do
    [ -e "$pidfile" ] || continue
    name="$(basename "$pidfile" .pid)"
    pid="$(cat "$pidfile")"
    if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
      echo "stop-all: removing stale PID file $pidfile (PID ${pid:-unknown} not running)"
      rm -f "$pidfile"
      continue
    fi
    cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    case "$cmd" in
      *"services/$name/src/server.js"*)
        kill "$pid" 2>/dev/null || true
        echo "stop-all: stopped $name (PID $pid)"
        ;;
      *)
        echo "stop-all: skipping PID $pid from $pidfile; command does not match services/$name/src/server.js: ${cmd:-unknown}" >&2
        ;;
    esac
    rm -f "$pidfile"
  done
fi
echo "stop-all: done"
