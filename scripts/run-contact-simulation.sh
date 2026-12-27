#!/usr/bin/env bash
# Runs hc-patients-service against a stand-in for hc-notifications-service and
# runs the hc-contact-confirmation collection.
#   bash scripts/run-contact-simulation.sh           # notifications healthy
#   bash scripts/run-contact-simulation.sh outage    # notifications answers 500
# Uses ports 3001 (patients) and 4010 (simulation). One-port mode on purpose:
# with --proxy, Postman CLI 1.98.0 does not pass -e variables to the mocks.
set -euo pipefail
cd "$(dirname "$0")/.."

mode="${1:-healthy}"
sim=postman/simulations/contact-confirmation
sim_env=()
expect_outage=false
if [ "$mode" = outage ]; then
  sim_env=(-e "$sim/outage.environment.yaml")
  expect_outage=true
elif [ "$mode" != healthy ]; then
  echo "usage: $0 [outage]" >&2
  exit 2
fi

for port in 3001 4010; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $port is already in use" >&2
    exit 1
  fi
done

mkdir -p .run
log=".run/contact-simulation-$mode.ndjson"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill -INT "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT

wait_for() { # url
  for _ in $(seq 1 30); do
    curl -s -o /dev/null "$1" && return 0
    sleep 1
  done
  echo "nothing answered at $1" >&2
  exit 1
}

postman simulation run "$sim/contact-confirmation.sim.yaml" ${sim_env[@]+"${sim_env[@]}"} \
  --port 4010 --output ndjson --no-history >"$log" 2>&1 &
pids+=($!)

KAFKA_ENABLED=false PORT=3001 \
  NOTIFICATIONS_SERVICE_URL=http://localhost:4010/hc-notifications-confirmations \
  node services/hc-patients-service/src/server.js >.run/contact-simulation-patients.log 2>&1 &
pids+=($!)

wait_for http://localhost:4010/
wait_for http://localhost:3001/health

result=0
postman collection run postman/collections/hc-contact-confirmation \
  -e postman/environments/local.environment.yaml \
  --env-var simulated=true --env-var expectOutage="$expect_outage" \
  --no-report-events || result=$?

sleep 1
echo "confirmation requests reaching the stand-in:"
grep -o '"event":"request".*"statusCode":[0-9]*' "$log" | grep -o '[0-9]*$' | sort | uniq -c
exit "$result"
