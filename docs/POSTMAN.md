# Postman artifacts

The Postman side of this demo maps 1:1 onto `docs/ARCHITECTURE.md` (the
contract). Everything lives in the repo so it diffs and reviews with the code.

## Layout

- `postman/collections/<service>/` — one Postman v3 (git-native) collection
  per service, with one request per route in the contract plus `GET /health`.
  Requests carry `pm.test` assertions for the happy path and the error cases
  the contract defines, and are `order`ed so a collection run passes on a
  fresh service start (e.g. book before cancel, order before results; created
  ids are chained through collection variables). Each collection resolves its
  base URL from an environment variable (`{{patientsBaseUrl}}`,
  `{{appointmentsBaseUrl}}`, `{{ehrBaseUrl}}`, `{{labOrdersBaseUrl}}`,
  `{{pharmacyBaseUrl}}`, `{{billingBaseUrl}}`, `{{notificationsBaseUrl}}`,
  `{{analyticsBaseUrl}}`).
- `postman/environments/local.environment.yaml` — the `local` environment:
  `http://localhost:3001`-`3008` for the eight services. No secrets; the demo
  needs no credentials. Error-case coverage: each POST route has a 400
  `validation_error` request; patients also covers bad `date_of_birth` and
  invalid `status` on PATCH.
- `postman/specs/<service>/openapi.yaml` — the OpenAPI specs in the location
  the workspace tooling expects. This directory is **gitignored and
  generated** by `scripts/sync-specs.sh`, which copies each
  `services/<service>/openapi.yaml` (the source of truth, written by the
  services) to `postman/specs/<service>/openapi.yaml`. Run it after checkout
  and before `postman workspace lint` / `postman workspace push` or spec
  linting. Note: spec lint (Spectral) also wants `info.description` and
  example values for path parameters in the specs; the seeded ids in
  `docs/ARCHITECTURE.md` (`pat-1001`, `apt-2001`, `lab-3001`, `rx-4001`,
  `inv-5001`, `ehr-6001`) are the example values to use.
- `.postman/resources.yaml` — the workspace binding plus
  `resourceNameMappings` that name the generated spec files.
  `workspace.id` is intentionally empty: binding to a real Postman workspace
  requires a signed-in `postman init`/push and is left to the repo owner.
  Entities under `postman/collections/`, `postman/environments/`, and
  `postman/specs/` are auto-discovered from these locations; the first
  `postman workspace push` records their cloud ids under `cloudResources`.

## Run locally

```sh
npm install                  # workspace deps (services + tests)
scripts/sync-specs.sh        # refresh postman/specs/ from services/*/openapi.yaml
scripts/run-collections.sh   # start services, run all 8 collections, stop services
```

`scripts/run-collections.sh` starts all services with `KAFKA_ENABLED=false`
and localhost URLs, waits for every `GET /health`, runs each collection with
`postman collection run <dir> -e postman/environments/local.environment.yaml`
(local runs need **no login and no API key**), prints per-collection
assertion counts, and stops the services on exit (trap). It exits non-zero if
anything fails. `scripts/start-all.sh` / `scripts/stop-all.sh` can also be
used by hand; PIDs and logs go to the gitignored `.run/` directory.

Lint without running anything:

```sh
postman collection lint postman/collections/<service>/
postman environment lint postman/environments/local.environment.yaml
postman workspace lint         # config + every discovered entity (specs after sync)
```

## Publish to the workspace

Publishing is the reviewed-branch step and needs a signed-in CLI:

```sh
scripts/sync-specs.sh
postman workspace push -y -m "<what changed>"
```

`push` creates/updates the discovered collections, the environment, and the
specs in the bound workspace (with a fresh `workspace.id` it creates/links
them on first push). CI (`.github/workflows/ci.yml`) never pushes: the
`collections` job only runs `scripts/run-collections.sh` and
`postman collection lint` locally, with no secrets.
