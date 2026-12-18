#!/usr/bin/env bash
# Copies the per-service OpenAPI specs (source of truth: services/<name>/openapi.yaml,
# maintained by the services) into postman/specs/<name>/openapi.yaml, the location
# referenced by .postman/resources.yaml for 'postman workspace push' / 'workspace lint'.
# postman/specs/ is gitignored: regenerate after checkout with this script.
set -euo pipefail
cd "$(dirname "$0")/.."

SERVICES="hc-patients-service hc-appointments-service hc-ehr-service hc-lab-orders-service hc-pharmacy-service hc-billing-service hc-notifications-service hc-analytics-service"

missing=0
for service in $SERVICES; do
  src="services/${service}/openapi.yaml"
  dest="postman/specs/${service}"
  if [ ! -f "$src" ]; then
    echo "sync-specs: missing $src (services not built yet?)" >&2
    missing=1
    continue
  fi
  mkdir -p "$dest"
  cp "$src" "$dest/openapi.yaml"
  echo "sync-specs: $src -> $dest/openapi.yaml"
done

if [ "$missing" -ne 0 ]; then
  echo "sync-specs: some specs were missing" >&2
  exit 1
fi
