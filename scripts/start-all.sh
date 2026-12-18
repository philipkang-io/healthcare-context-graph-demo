#!/usr/bin/env bash
# Starts all 8 hc-* services in the background with Kafka disabled and
# localhost URLs, waits for every GET /health. Logs and PIDs go to the
# gitignored .run/ directory. Stop with scripts/stop-all.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR=.run
mkdir -p "$RUN_DIR"

export KAFKA_ENABLED=false
export PATIENTS_SERVICE_URL=http://localhost:3001
export APPOINTMENTS_SERVICE_URL=http://localhost:3002
export EHR_SERVICE_URL=http://localhost:3003
export LAB_ORDERS_SERVICE_URL=http://localhost:3004
export PHARMACY_SERVICE_URL=http://localhost:3005
export BILLING_SERVICE_URL=http://localhost:3006
export NOTIFICATIONS_SERVICE_URL=http://localhost:3007
export ANALYTICS_SERVICE_URL=http://localhost:3008

NAMES="hc-patients-service hc-appointments-service hc-ehr-service hc-lab-orders-service hc-pharmacy-service hc-billing-service hc-notifications-service hc-analytics-service"
PORTS="3001 3002 3003 3004 3005 3006 3007 3008"

for entry in $(paste -d: <(echo "$NAMES" | tr ' ' '\n') <(echo "$PORTS" | tr ' ' '\n')); do
  name="${entry%%:*}"
  port="${entry##*:}"
  echo "start-all: starting $name on port $port"
  node "services/$name/src/server.js" >"$RUN_DIR/$name.log" 2>&1 &
  echo $! >"$RUN_DIR/$name.pid"
done

fail=0
for entry in $(paste -d: <(echo "$NAMES" | tr ' ' '\n') <(echo "$PORTS" | tr ' ' '\n')); do
  name="${entry%%:*}"
  port="${entry##*:}"
  attempts=0
  until curl -sf "http://localhost:$port/health" >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 30 ]; then
      echo "start-all: $name did not become healthy; see $RUN_DIR/$name.log" >&2
      fail=1
      break
    fi
    sleep 1
  done
  [ "$fail" -eq 0 ] && echo "start-all: $name healthy on port $port"
done

if [ "$fail" -ne 0 ]; then
  echo "start-all: a service failed to start; stopping everything" >&2
  "$(dirname "$0")/stop-all.sh" || true
  exit 1
fi
echo "start-all: all 8 services healthy"
