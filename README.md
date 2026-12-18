# Healthcare Context Graph Demo

Synthetic multi-service healthcare app used to demo Postman's Context Graph (Agent Context).
All data is fictional. No live Kafka broker is required; topics are declared in source.

## Layout

- `docs/ARCHITECTURE.md` — the contract everything must match 1:1.
- `services/<name>/` — the eight `hc-*` services (per-service `openapi.yaml`
  is the spec source of truth).
- `postman/` — Postman v3 collections per service, the `local` environment,
  and generated spec copies; see `docs/POSTMAN.md`.
- `scripts/` — `sync-specs.sh`, `start-all.sh`, `stop-all.sh`,
  `run-collections.sh`; see `docs/POSTMAN.md`.

CI: `.github/workflows/ci.yml` runs unit tests and the collection
run + lint with no secrets.
