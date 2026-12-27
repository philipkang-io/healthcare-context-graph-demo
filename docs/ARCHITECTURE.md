# Architecture & Contracts

Synthetic healthcare microservices (fictional data only) used to demo Postman's Context Graph.
Everything here is the **source of truth** that services, OpenAPI specs, Postman collections and
the demo script must match 1:1.

## Naming (important)

All services use the `hc-` prefix and routes use `/api/v2/...`. Do not rename. The Postman team's
Context Graph is shared across repos, and unprefixed names (`patients-service`, `/api/patients/:id`)
collide with unrelated sources.

## Stack conventions (Context Graph indexed these cleanly in the spike)

- Node.js (>=20) + Express 4, CommonJS. Dependencies: `express`, `axios`, `kafkajs`; dev: `supertest`.
- **HTTP clients**: `axios.get(`${SOME_SERVICE_URL}/api/v2/...`)` with the URL base read from an env var
  with an explicit default (`process.env.X_SERVICE_URL || 'http://hc-x-service:300N'`). One file per
  upstream in `src/clients/<upstream>Client.js`. Keep the full path literal in a template string.
- **Kafka**: `kafkajs`. Producer call sites use a **string literal** topic: `producer.send({ topic: 'patient.created', ... })`.
  Consumers: `consumer.subscribe({ topic: 'patient.created' })` (string literal, one call per topic).
  `clientId` and consumer `groupId` equal the service name. Put these in `src/kafka.js` (producer) and `src/consumer.js` (consumer).
- `KAFKA_ENABLED=false` makes publish a no-op that logs and consumers not start (used by CI/collections). Default `true`.
- Every service: `GET /health` -> `200 {"status":"ok","service":"<name>"}` (not part of the Kafka/HTTP dependency story).
- In-memory stores with seed data. No DB, no live broker, no network in unit tests (inject mock publisher + mock HTTP client via `createApp(deps)`).
- Error body everywhere: `{"error":"<snake_code>","message":"<text>"}`. Unknown upstream patient (upstream 404) -> `404 patient_not_found`. Upstream unreachable/5xx -> `502 upstream_unavailable`.
- Kafka message value envelope (JSON): `{"event_id","event_type","occurred_at","source","data"}`; message key = primary resource id.
- `audit.event` data: `{"actor","action","resource_type","resource_id"}`. Publishers of audit.event emit it on every successful mutation.
- Layout per service: `services/<name>/{package.json,openapi.yaml,src/app.js,src/server.js,src/kafka.js,src/consumer.js(if consumes),src/clients/*.js,test/*.test.js}`. Test script: `node --test test/`.
- Seed IDs are fixed and used by Postman collections: patients `pat-1001` (active), `pat-1002` (active), `pat-1003` (inactive); appointment `apt-2001` (pat-1001); lab order `lab-3001` (pat-1001); prescription `rx-4001` (pat-1001); invoice `inv-5001` (pat-1001); ehr record `ehr-6001` (pat-1001).
- No emails, no real phone numbers (use `555-01xx`), no local paths, no secrets anywhere.

## Validation & hardening rules (apply to every service)

- `express.json({ limit: '32kb' })`; a terminal error middleware returns `400 {"error":"invalid_json","message":...}` for body-parse errors, `413 payload_too_large` for oversize bodies, and `500 {"error":"internal_error","message":"internal error"}` otherwise. Never include `err.stack` or `err.message` of unexpected errors in a response.
- All identifier inputs (path params and body fields such as `patient_id`, `appointment_id`) must be strings matching `^[A-Za-z0-9_-]+$`; otherwise `400 validation_error`. Every outbound client wraps ids in `encodeURIComponent`.
- Body validation is type-strict: required strings must be non-empty `string`s (not numbers/arrays/objects); `date_of_birth` must be `YYYY-MM-DD`; `start_time` must parse as an ISO-8601 date-time; `amount_cents` a non-negative integer; `allergies` an array of strings. Violations -> `400 validation_error` (every POST route has this 400, documented in OpenAPI and exercised by the collections).
- `contact` (patients) when supplied must be an object with string `phone` and `preferred_channel` in `sms|voice|portal`; only those two keys are copied. When omitted it defaults to `{"phone":"555-0100","preferred_channel":"portal"}` so `contact`, `/summary.phone` and `/summary.preferred_channel` are never null. PATCH of `contact`/`status` is validated the same way; PATCH with a missing/non-object body -> `400 validation_error`.
- Producer call sites: `src/kafka.js` must contain one literal `producer.send({ topic: '<name>', ... })` per topic the service publishes (same pattern in all services that publish).
- Scripts: `start-all.sh` refuses to start if a port 3001-3008 is already in use, requires the `/health` `service` field to match, and traps EXIT/INT/TERM to stop; `stop-all.sh` only signals PIDs whose command line is `node services/<name>/src/server.js`.

## Services, ports, env vars

| Service | Port | Env URL var consumed |
|---|---|---|
| hc-patients-service | 3001 | – |
| hc-appointments-service | 3002 | PATIENTS_SERVICE_URL |
| hc-ehr-service | 3003 | PATIENTS_SERVICE_URL |
| hc-lab-orders-service | 3004 | PATIENTS_SERVICE_URL, EHR_SERVICE_URL |
| hc-pharmacy-service | 3005 | PATIENTS_SERVICE_URL, EHR_SERVICE_URL |
| hc-billing-service | 3006 | PATIENTS_SERVICE_URL, APPOINTMENTS_SERVICE_URL |
| hc-notifications-service | 3007 | PATIENTS_SERVICE_URL |
| hc-analytics-service | 3008 | – |

Default URL form: `http://hc-patients-service:3001` etc. (docker/k8s-style DNS names).

## Patient schema (hc-patients-service)

```json
{ "patient_id": "pat-1001", "first_name": "Ada", "last_name": "Example", "date_of_birth": "1980-01-01",
  "status": "active", "contact": { "phone": "555-0101", "preferred_channel": "sms" },
  "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z" }
```
`status` in `active|inactive`; `preferred_channel` in `sms|voice|portal`.
Seed: pat-1001 Ada Example, pat-1002 Ben Sample, pat-1003 Cleo Demo (inactive).

## HTTP API by service

### hc-patients-service
| Method & path | Behaviour |
|---|---|
| `POST /api/v2/patients` | body requires first_name,last_name,date_of_birth (optional contact). 201 Patient. 400 `validation_error`. Publishes `patient.created` + `audit.event`. |
| `GET /api/v2/patients/search?q=` | case-insensitive match on first/last name. 200 `{"results":[Patient],"total":n}`. 400 `missing_query` if q absent/empty. **Declare before `/:patient_id`.** |
| `GET /api/v2/patients/:patient_id` | 200 Patient, 404 `patient_not_found`. |
| `PATCH /api/v2/patients/:patient_id` | partial update of first_name,last_name,contact,status. 200 Patient; 404; 400 `invalid_field` for unknown/immutable fields (incl. patient_id). Publishes `patient.updated` + `audit.event`. |
| `GET /api/v2/patients/:patient_id/summary` | 200 `{"patient_id","display_name":"Ada Example","status","preferred_channel","phone"}`; 404. |

Publishes: `patient.created`, `patient.updated`, `audit.event`. Consumes: nothing.

### hc-appointments-service (calls patients: `GET /api/v2/patients/:patient_id`)
- `POST /api/v2/appointments` body `{patient_id, start_time, reason}` -> verifies patient (404 `patient_not_found`; inactive patient -> 409 `patient_inactive`) -> 201 `{appointment_id, patient_id, start_time, reason, status:"booked"}`. Publishes `appointment.booked` + `audit.event`.
- `GET /api/v2/appointments/:appointment_id` -> 200 / 404 `appointment_not_found`.
- `POST /api/v2/appointments/:appointment_id/cancel` -> 200 status `cancelled`; 404; 409 `already_cancelled`. Publishes `appointment.cancelled` + `audit.event`.
Publishes: appointment.booked, appointment.cancelled, audit.event. Consumes: nothing.

### hc-ehr-service (calls patients: `GET /api/v2/patients/:patient_id/summary`)
- `GET /api/v2/ehr/:patient_id/records` -> 200 `{patient_id, display_name, records:[{record_id,type,note,allergies?:[string]}]}`; upstream 404 -> 404 `patient_not_found`.
- `POST /api/v2/ehr/:patient_id/records` body `{type, note, allergies?}` -> 201 record; validates patient via summary call. Publishes `audit.event`.
Consumes: `patient.created`, `patient.updated` (maintain a local demographics cache). Publishes: audit.event.

The consumer accepts both patient payload shapes: id from `id` or `patient_id`; channel from the `preferred` entry of `contact_methods[]` (`phone` is cached as `voice`; no preferred entry -> `null`), else from `contact.preferred_channel`. This lets the consumer ship before the breaking change below.

### hc-lab-orders-service (calls patients `GET /api/v2/patients/:patient_id`; ehr `GET /api/v2/ehr/:patient_id/records`)
- `POST /api/v2/lab-orders` body `{patient_id, test_code}` -> verify patient + fetch ehr records -> 201 `{order_id, patient_id, test_code, status:"ordered"}`. Publishes `audit.event`.
- `GET /api/v2/lab-orders/:order_id` -> 200 / 404 `lab_order_not_found`.
- `POST /api/v2/lab-orders/:order_id/results` body `{result_value, unit}` -> 200 status `resulted`; 404. Publishes `lab.result.available` + `audit.event`.

### hc-pharmacy-service (calls patients `GET /api/v2/patients/:patient_id`; ehr `GET /api/v2/ehr/:patient_id/records`)
- `POST /api/v2/prescriptions` body `{patient_id, medication, dose}` -> verifies patient, reads ehr allergies; medication in allergies -> 409 `allergy_conflict`; else 201 `{prescription_id, patient_id, medication, dose, status:"issued"}`. Publishes `prescription.issued` + `audit.event`.
- `GET /api/v2/prescriptions/:prescription_id` -> 200 / 404 `prescription_not_found`.

### hc-billing-service (calls patients `GET /api/v2/patients/:patient_id/summary`; appointments `GET /api/v2/appointments/:appointment_id`)
- `POST /api/v2/invoices` body `{patient_id, appointment_id, amount_cents}` -> verify patient + appointment (404 `appointment_not_found`; appointment of a different patient -> 409 `appointment_patient_mismatch`) -> 201 `{invoice_id, patient_id, appointment_id, amount_cents, status:"issued"}`. Publishes `invoice.issued` + `audit.event`.
- `GET /api/v2/invoices/:invoice_id` -> 200 / 404 `invoice_not_found`.
- `GET /api/v2/invoices/:invoice_id/review` -> 200 `{invoice, patient:{patient_id,display_name,status}, appointment}` (no contact details); 404 `invoice_not_found|patient_not_found|appointment_not_found`; 502 `upstream_unavailable`. No authentication.
- `POST /api/v2/invoices/:invoice_id/approve` -> 200 invoice with `status:"approved"`; 404 `invoice_not_found`; 409 `already_reviewed` (already approved or denied). Publishes `invoice.approved` + `audit.event` (action `approve`).
- `POST /api/v2/invoices/:invoice_id/deny` body `{reason}` (non-blank string, max 500) -> 200 invoice with `status:"denied"` and `denial_reason`; 400 `validation_error`; 404; 409 as above. Publishes `invoice.denied` + `audit.event` (action `deny`). The reason is not put in any event.
- Approve and deny call no upstream service and have no authentication. Event data: `{invoice_id,patient_id,appointment_id,amount_cents,status}`. If the decision event cannot be published, the decision is kept and the 200 body carries `notification_warning`.

If publishing fails, the stored invoice is kept and `POST` still returns 201 (a 5xx would invite retries and duplicate invoices). Each failure is logged with topic and invoice id; a failed `invoice.issued` does not stop the `audit.event` attempt. The event is not redelivered. A failed producer connect is retried on the next publish.

### hc-notifications-service (calls patients `GET /api/v2/patients/:patient_id/summary`)
- `GET /api/v2/notifications?patient_id=` -> 200 `{"notifications":[{notification_id,patient_id,channel,subject,topic}]}`; 400 `missing_patient_id`.
- `POST /api/v2/notifications/preview` body `{patient_id, subject}` -> looks up summary -> 200 `{channel, to_phone, subject}` (404 `patient_not_found`). (HTTP path for the collection to exercise the patients call.)
Consumes: `appointment.booked`, `lab.result.available`, `invoice.issued`, `invoice.approved`, `invoice.denied`, `prescription.issued` (each handler looks up patient summary, stores a notification). Publishes: nothing.

### hc-analytics-service
- `GET /api/v2/analytics/summary` -> 200 `{"patients_created":n,"patients_updated":n,"audit_events":n}`.
Consumes: `patient.created`, `patient.updated`, `audit.event`. Publishes: nothing. Calls nobody.

## Kafka topic matrix (must match exactly)

| Topic | Publishers | Subscribers |
|---|---|---|
| patient.created | hc-patients | hc-ehr, hc-analytics |
| patient.updated | hc-patients | hc-ehr, hc-analytics |
| audit.event | patients, appointments, ehr, lab-orders, pharmacy, billing | hc-analytics |
| appointment.booked | hc-appointments | hc-notifications |
| appointment.cancelled | hc-appointments | – |
| lab.result.available | hc-lab-orders | hc-notifications |
| prescription.issued | hc-pharmacy | hc-notifications |
| invoice.issued | hc-billing | hc-notifications |
| invoice.approved | hc-billing | hc-notifications |
| invoice.denied | hc-billing | hc-notifications |

## Sync dependency graph (Hop 1 / Hop 2 for patients GET /api/v2/patients/:patient_id)

- Hop 1 callers of `GET /api/v2/patients/:patient_id`: appointments, lab-orders, pharmacy.
- Hop 1 callers of `GET /api/v2/patients/:patient_id/summary`: ehr, billing, notifications.
- Hop 2: lab-orders & pharmacy -> ehr -> patients; billing -> appointments -> patients.

## Postman assets

- `postman/collections/<service>/` — one v3 collection per service (all 8), requests for every route above, `pm.test` assertions for happy path and error cases (404/400/409). Collection-level variable `baseUrl` from environment var per service.
- `postman/environments/local.environment.yaml` — localhost URLs for ports above (no secrets).
- OpenAPI specs: `services/<name>/openapi.yaml` (OpenAPI 3.0.3, `servers` uses default service URL, every route + error responses, schemas matching this doc).
- Workspace `Healthcare Context Graph Demo`, id in `.postman/resources.yaml`. Only the orchestrator pushes to the cloud workspace.

## CI (`.github/workflows/ci.yml`, no secrets)

1. `npm ci && npm test` (all unit tests, offline).
2. Start all 8 services with `KAFKA_ENABLED=false` on localhost, wait for `/health`, run every Postman collection, lint collections/workspace.
Helper scripts live in `scripts/` (`start-all.sh`, `stop-all.sh`, `run-collections.sh`).

## Breaking-change scenario (authored later, not now)

Branch `breaking/patients-contact-payload` on hc-patients-service: renames `patient_id` -> `id`
and reshapes `contact` -> `contact_methods[]` in `GET /api/v2/patients/:patient_id`.
