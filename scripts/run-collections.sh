#!/usr/bin/env bash
# Starts all 8 services (scripts/start-all.sh), runs every Postman v3
# collection against postman/environments/local.environment.yaml with the
# Postman CLI ('postman collection run' on local files needs no login and no
# API key), prints per-collection assertion counts, and stops the services via
# a trap. Exits non-zero if any service fails to start or any assertion fails.
set -euo pipefail
cd "$(dirname "$0")/.."

cleanup() {
  scripts/stop-all.sh || true
}
trap cleanup EXIT

scripts/start-all.sh

RUN_DIR=.run
mkdir -p "$RUN_DIR"

overall=0
for collection_dir in postman/collections/*/; do
  name="$(basename "$collection_dir")"
  echo "run-collections: running $name"
  report_dir="$RUN_DIR/collection-runs/$name"
  rm -rf "$report_dir"
  mkdir -p "$report_dir"
  run_ok=0
  postman collection run "$collection_dir" \
      -e postman/environments/local.environment.yaml \
      --no-report-events \
      --output "$report_dir" || run_ok=$?
  summary="$(find "$report_dir" -name '*.collection-run-summary.yaml' | head -n 1)"
  if [ -n "$summary" ]; then
    total="$(awk '/^  tests:/{intests=1; next} intests && /executed:/{print $2; exit}' "$summary")"
    failed="$(awk '/^  tests:/{intests=1; next} intests && /failed:/{print $2; exit}' "$summary")"
    passed=$(( ${total:-0} - ${failed:-0} ))
    echo "run-collections: $name assertions: $passed passed / ${failed:-0} failed / ${total:-0} total"
  else
    echo "run-collections: $name no summary report found" >&2
    overall=1
  fi
  if [ "$run_ok" -ne 0 ]; then
    echo "run-collections: $name run FAILED" >&2
    overall=1
  fi
done

[ "$overall" -ne 0 ] && { echo "run-collections: one or more collections failed" >&2; exit 1; }
echo "run-collections: all collections passed"
