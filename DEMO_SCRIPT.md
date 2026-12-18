# Demo script: cross-service context for your agent

Live flow for the Postman Context Graph (Agent Context) using this repo
(`philipkang-io/healthcare-context-graph-demo`) and the Postman workspace
**Healthcare Context Graph Demo**.

The graph is built from two sources, both ingested with the Postman CLI:

```sh
postman context-graph ingest git https://github.com/philipkang-io/healthcare-context-graph-demo
postman context-graph ingest workspaces -w 03a91638-ee6a-4589-bee5-b7db2b7bc559
postman context-graph ingest status --source <sourceId>      # wait for COMPLETED
```

Kafka topics, producers and consumers are discovered statically from source
(`kafkajs` call sites). No broker is running.

## The system

Eight services, all prefixed `hc-` and routed under `/api/v2`:

| Service | Calls (sync) | Publishes | Consumes |
|---|---|---|---|
| hc-patients-service | none | patient.created, patient.updated, audit.event | none |
| hc-appointments-service | patients | appointment.booked, appointment.cancelled, audit.event | none |
| hc-ehr-service | patients | audit.event | patient.created, patient.updated |
| hc-lab-orders-service | patients, ehr | lab.result.available, audit.event | none |
| hc-pharmacy-service | patients, ehr | prescription.issued, audit.event | none |
| hc-billing-service | patients, appointments | invoice.issued, audit.event | none |
| hc-notifications-service | patients | none | appointment.booked, lab.result.available, invoice.issued, prescription.issued |
| hc-analytics-service | none | none | patient.created, patient.updated, audit.event |

Hop 1 callers of `GET /api/v2/patients/:patient_id`: appointments, lab-orders, pharmacy.
Hop 2: lab-orders and pharmacy go through ehr; billing goes through appointments.

## Before you start

- The Context Graph is **team-wide**. Other repos in the same Postman team can show up in answers.
  That is why every service here is `hc-` prefixed and every route is `/api/v2/...`.
- Prompts are phrasing-sensitive. If an answer says it cannot find a "healthcare" service, anchor the
  prompt to the repo name or the `hc-` prefix, as in step 1 below.
- `ingest workspaces` skips a workspace whose own text says it is a synthetic demo or that only targets
  localhost. The specs here describe the services as plain APIs and the workspace has a `staging`
  environment, which is why it ingests. Keep it that way if you edit them.

## Step 1: API landscape

**Prompt**

> List the API endpoints in the healthcare-context-graph-demo repo

Verified answer (excerpt): 8 services, each with a `GET /health` probe plus the routes below.

| Service | Routes |
|---|---|
| hc-patients-service | `POST /api/v2/patients`, `GET /api/v2/patients/search`, `GET|PATCH /api/v2/patients/:patient_id`, `GET /api/v2/patients/:patient_id/summary` |
| hc-appointments-service | `POST /api/v2/appointments`, `GET /api/v2/appointments/:appointment_id`, `POST /api/v2/appointments/:appointment_id/cancel` |
| hc-ehr-service | `GET|POST /api/v2/ehr/:patient_id/records` |
| hc-lab-orders-service | `POST /api/v2/lab-orders`, `GET /api/v2/lab-orders/:order_id`, `POST /api/v2/lab-orders/:order_id/results` |
| hc-pharmacy-service | `POST /api/v2/prescriptions`, `GET /api/v2/prescriptions/:prescription_id` |
| hc-billing-service | `POST /api/v2/invoices`, `GET /api/v2/invoices/:invoice_id` |
| hc-notifications-service | `GET /api/v2/notifications`, `POST /api/v2/notifications/preview` |
| hc-analytics-service | `GET /api/v2/analytics/summary` |

The same answer was also obtained by listing the `hc-*` service names in the prompt.
The unanchored wording "List the API endpoints in the healthcare demo app" returned
"no match" on both clean attempts (a third attempt, run in parallel with other asks, errored with "Access denied"),
so do not use it live.

## Step 2: Blast radius

**Prompt**

> What services and topics would be affected if I change GET /api/v2/patients/:patient_id?

Verified answer (excerpt):

- Direct callers of `GET /api/v2/patients/:patient_id` (confidence 0.95):
  - hc-appointments-service via `POST /api/v2/appointments` (`src/clients/patientsClient.js:7`)
  - hc-lab-orders-service via `POST /api/v2/lab-orders` (`src/clients/patientsClient.js:8`)
  - hc-pharmacy-service via `POST /api/v2/prescriptions` (`src/clients/patientsClient.js:8`)
- Topics published by hc-patients-service and their subscribers:
  - `patient.created`: hc-ehr-service, hc-analytics-service (plus a stale unprefixed `appointments-service`, see Known issues)
  - `patient.updated`: hc-ehr-service, hc-analytics-service
  - `audit.event`: hc-analytics-service

Talking point: the HTTP callers and the Kafka consumers are different blast radii. The graph shows both.

## Step 3: Pub/sub map

**Prompt**

> List all Kafka topics, publishers, and subscribers in the healthcare demo

Verified answer (8 topics, matches the table above):

| Topic | Publishers | Subscribers |
|---|---|---|
| appointment.booked | hc-appointments-service | hc-notifications-service |
| appointment.cancelled | hc-appointments-service | none recorded |
| audit.event | patients, appointments, ehr, lab-orders, pharmacy, billing (9 endpoints) | hc-analytics-service |
| invoice.issued | hc-billing-service | hc-notifications-service |
| lab.result.available | hc-lab-orders-service | hc-notifications-service |
| patient.created | hc-patients-service (plus a stale unprefixed `patients-service`) | hc-ehr-service, hc-analytics-service, plus stale `appointments-service` |
| patient.updated | hc-patients-service | hc-ehr-service, hc-analytics-service |
| prescription.issued | hc-pharmacy-service | hc-notifications-service |

Talking point: `appointment.cancelled` has no subscriber. The graph surfaces that gap on its own.

## Step 4: Breaking-change PR

Pull request: https://github.com/philipkang-io/healthcare-context-graph-demo/pull/1
Branch: `breaking/patients-contact-payload` (base `main`).

What it changes in `hc-patients-service` (v2.0.0):

- `patient_id` becomes `id` in every Patient payload (GET, POST, PATCH, search, and the
  `patient.created` / `patient.updated` event data).
- `contact { phone, preferred_channel }` becomes `contact_methods[] { type, value, preferred }`.

What it deliberately leaves alone: every downstream service and collection.

Why it is a good demo:

1. The patients service tests and collection pass, and the PR's CI is green (unit tests and all collections).
2. Most callers only read `status` or check existence, so they keep working.
3. One consumer breaks silently: `hc-ehr-service` reads `patient.patient_id` and
   `patient.contact.preferred_channel` from `patient.created` / `patient.updated`
   (`services/hc-ehr-service/src/consumer.js`). Its demographics cache stops updating.
   No HTTP collection or unit test covers that path. The graph finds it through the topic edge.

Live move: run the Step 2 prompt against the PR's change, then point at `hc-ehr-service` under
`patient.created` / `patient.updated`.

The PR also adds `.github/workflows/pr-impact-analysis.yml`. When a `POSTMAN_API_KEY` repo secret
exists and the PR touches `services/*/openapi.yaml` from the same repo, it computes the changed
operations (`scripts/pr-impact.sh`), asks the Context Graph what they affect, and comments on the PR.
With no secret it is skipped.

## Run it locally

```sh
npm ci
npm test                          # unit tests, no network, no broker
bash scripts/sync-specs.sh        # copies services/*/openapi.yaml to postman/specs/
bash scripts/run-collections.sh   # starts all 8 services (KAFKA_ENABLED=false), runs every collection
```

Ports 3001 to 3008 must be free. `start-all.sh` refuses to start otherwise.

## Known issues

- **Stale spike nodes.** The first commit of this repo had unprefixed `patients-service` and
  `appointments-service`. The graph merged them into their `hc-` successors but kept one wrong edge
  (`appointments-service` as a subscriber of `patient.created`, and `patients-service` as a publisher). The ingest log says
  that edge cannot be deleted. Expect it to appear in Steps 2 and 3, and mention it as a leftover from an earlier commit.
- **Step 1 now lists the stale entries too.** In the final run, Step 1 also showed `patients-service` and `appointments-service`, labelled "being merged into" their `hc-` successors.
- **Visual graph not verified.** The Explore view (Agent Context) is a team-wide canvas (20 workspaces, 34 APIs, 121 endpoints at the time of the run). Rendering of the `hc-*` nodes was not checked; do a manual pass before presenting and use the legend to hide other sources.
- **Unanchored prompts.** The graph resolves service names, not repo topics, so "healthcare" alone can miss.
- **Postman CLI installer.** CI installs the Postman CLI with its official install script, which is not pinned.
