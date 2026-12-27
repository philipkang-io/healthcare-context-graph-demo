#!/usr/bin/env bash
# Runs hc-billing-service against stand-ins for hc-patients-service and
# hc-appointments-service, and runs the hc-invoice-review collection.
#   bash scripts/run-invoice-review-simulation.sh           # both healthy
#   bash scripts/run-invoice-review-simulation.sh outage    # both answer 500
# Uses ports 3006 (billing) and 4010 (simulation). One-port mode on purpose:
# with --proxy, Postman CLI 1.98.0 does not pass -e variables to the mocks.
set -euo pipefail
cd "$(dirname "$0")/.."

mode="${1:-healthy}"
sim=postman/simulations/invoice-review
sim_env=()
expect_outage=false
if [ "$mode" = outage ]; then
  sim_env=(-e "$sim/outage.environment.yaml")
  expect_outage=true
elif [ "$mode" != healthy ]; then
  echo "usage: $0 [outage]" >&2
  exit 2
fi

for port in 3006 4010; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $port is already in use" >&2
    exit 1
  fi
done

mkdir -p .run
log=".run/invoice-review-simulation-$mode.ndjson"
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

postman simulation run "$sim/invoice-review.sim.yaml" ${sim_env[@]+"${sim_env[@]}"} \
  --port 4010 --output ndjson --no-history >"$log" 2>&1 &
pids+=($!)

KAFKA_ENABLED=false PORT=3006 \
  PATIENTS_SERVICE_URL=http://localhost:4010/hc-billing-patients \
  APPOINTMENTS_SERVICE_URL=http://localhost:4010/hc-billing-appointments \
  node services/hc-billing-service/src/server.js >.run/invoice-review-simulation-billing.log 2>&1 &
pids+=($!)

wait_for http://localhost:4010/
wait_for http://localhost:3006/health

result=0
postman collection run postman/collections/hc-invoice-review \
  -e postman/environments/local.environment.yaml \
  --env-var expectOutage="$expect_outage" \
  --no-report-events --timeout-request 10000 --timeout 60000 || result=$?

sleep 1
echo "requests reaching the stand-ins:"
grep -o '"event":"request".*"statusCode":[0-9]*' "$log" | grep -o '[0-9]*$' | sort | uniq -c
exit "$result"
