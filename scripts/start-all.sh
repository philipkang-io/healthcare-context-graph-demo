#!/usr/bin/env bash
# Starts all 8 hc-* services in the background with Kafka disabled and
# localhost URLs, waits for every GET /health, and verifies the health
# `service` field equals the service name. Logs and PIDs go to the
# gitignored .run/ directory. Stop with scripts/stop-all.sh.
#
# Refuses to start (non-zero) if any port 3001-3008 is already listening or
# a live PID file exists in .run/. Traps INT/TERM (and EXIT, while still
# starting) so a failed or interrupted start never leaves stray processes;
# on success the trap is cleared and services keep running.
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR=.run
mkdir -p "$RUN_DIR"

NAMES="hc-patients-service hc-appointments-service hc-ehr-service hc-lab-orders-service hc-pharmacy-service hc-billing-service hc-notifications-service hc-analytics-service"
PORTS="3001 3002 3003 3004 3005 3006 3007 3008"

port_in_use() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
  elif command -v nc >/dev/null 2>&1; then
    nc -z localhost "$port" >/dev/null 2>&1
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && exec 3>&- 3<&-
  fi
}

STARTED_PIDS=""
STARTED_PIDFILES=""
cleanup_started() {
  local pid pidfile
  for pid in $STARTED_PIDS; do
    kill "$pid" 2>/dev/null || true
  done
  for pidfile in $STARTED_PIDFILES; do
    rm -f "$pidfile"
  done
  for pid in $STARTED_PIDS; do
    wait "$pid" 2>/dev/null || true
  done
}

# While starting, any exit (error or explicit exit 1) or signal stops what
# we started. Cleared once every service is verified healthy.
trap 'cleanup_started' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Refuse to start if any port 3001-3008 is already in use.
for port in $PORTS; do
  if port_in_use "$port"; then
    echo "start-all: refusing to start; port $port is already in use" >&2
    exit 1
  fi
done

# Refuse to start if a live PID file exists in .run/.
for pidfile in "$RUN_DIR"/*.pid; do
  [ -e "$pidfile" ] || continue
  pid="$(cat "$pidfile")"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "start-all: refusing to start; $pidfile points at live PID $pid (run scripts/stop-all.sh first)" >&2
    exit 1
  fi
  echo "start-all: removing stale PID file $pidfile" >&2
  rm -f "$pidfile"
done

export KAFKA_ENABLED=false
export PATIENTS_SERVICE_URL=http://localhost:3001
export APPOINTMENTS_SERVICE_URL=http://localhost:3002
export EHR_SERVICE_URL=http://localhost:3003
export LAB_ORDERS_SERVICE_URL=http://localhost:3004
export PHARMACY_SERVICE_URL=http://localhost:3005
export BILLING_SERVICE_URL=http://localhost:3006
export NOTIFICATIONS_SERVICE_URL=http://localhost:3007
export ANALYTICS_SERVICE_URL=http://localhost:3008

for entry in $(paste -d: <(echo "$NAMES" | tr ' ' '\n') <(echo "$PORTS" | tr ' ' '\n')); do
  name="${entry%%:*}"
  port="${entry##*:}"
  echo "start-all: starting $name on port $port"
  node "services/$name/src/server.js" >"$RUN_DIR/$name.log" 2>&1 &
  pid=$!
  echo "$pid" >"$RUN_DIR/$name.pid"
  STARTED_PIDS="$STARTED_PIDS $pid"
  STARTED_PIDFILES="$STARTED_PIDFILES $RUN_DIR/$name.pid"
done

for entry in $(paste -d: <(echo "$NAMES" | tr ' ' '\n') <(echo "$PORTS" | tr ' ' '\n')); do
  name="${entry%%:*}"
  port="${entry##*:}"
  attempts=0
  while true; do
    health="$(curl -sf "http://localhost:$port/health" 2>/dev/null)" && {
      service="$(printf '%s' "$health" | sed -n 's/.*"service" *: *"\([^"]*\)".*/\1/p' | head -n1)"
      if [ "$service" = "$name" ]; then
        echo "start-all: $name healthy on port $port"
        break
      fi
    }
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 30 ]; then
      echo "start-all: $name did not become healthy on port $port; see $RUN_DIR/$name.log" >&2
      echo "start-all: a service failed to start; stopping everything" >&2
      exit 1
    fi
    sleep 1
  done
done

# Success: leave services running; do not stop them on exit.
trap - EXIT INT TERM
echo "start-all: all 8 services healthy"
