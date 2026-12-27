# Demo script v2: from "what breaks?" to "prove it works"

Repo: `philipkang-io/healthcare-context-graph-demo`
Workspace: **Healthcare Context Graph Demo** (`03a91638-ee6a-4589-bee5-b7db2b7bc559`)
Extends `DEMO_SCRIPT.md`. All data is fictional.

## Status: read before presenting

| Act | Story | Status |
|---|---|---|
| 1 | Find what a change breaks | Built. Rehearsed 2026-12-26. Run notes are in the appendix |
| 2 | Fix the silent break and test it | Built on `act2/ehr-accepts-both-patient-shapes`. Rehearsed 2026-12-26 (4 fail, then 5 pass, clean reset). No CI run |
| 3 | Confirm contact updates, survive an outage (video #5) | Built on `act3/contact-change-confirmation`. Rehearsed 2026-12-26 (3.1 to 3.3). Collection `hc-contact-confirmation` is in the workspace. No CI run |
| 4 | Second agent extends invoice review (video #6) | Built on `act4/invoice-review`. Simulation runs checked 2026-12-26, not yet presented. Items are in the workspace. No CI run |

Core meeting: Acts 1 and 2. Follow-ons: Acts 3 and 4.
**Don't merge the Act 2, 3 or 4 branches into `main`.** `main` is the "before" state; with the fix merged, PR #1 no longer breaks EHR.

Act 2, 3 and 4 results were observed locally.

## Audience

| Buyer | What they care about | Acts |
|---|---|---|
| Platform Engineering | Sprawl, ownership, agents with real context | 1, 4 |
| Product Engineering | Changing APIs without breaking consumers | 1, 2 |
| Quality | Gaps in test coverage, failure behavior | 2, 3 |

Ask first:
1. When did an API change last break a service you didn't expect?
2. How do you find the consumers of an endpoint or event today?
3. Are coding agents changing your services? What do they know about dependencies?

## Before you start

- [ ] Open this script on GitHub or from a copy. Switching branches in Acts 3 and 4 changes or removes the file.
- [ ] Context Graph ingest shows `COMPLETED` for the repo and workspace sources.
- [ ] Run the Act 1 prompts once. They are phrasing-sensitive.
- [ ] Check out `main` (`git switch main`). On the Act 2 branch, `consumer.js` already has the fix.
- [ ] `npm ci && npm test && bash scripts/sync-specs.sh && bash scripts/run-collections.sh`
- [ ] Ports 3001-3008 are free.
- [ ] Start services with `scripts/start-all.sh` (sets `KAFKA_ENABLED=false`). Without it and with no broker, publishing routes can fail.
- [ ] Before Acts 3 and 4, stop them with `scripts/stop-all.sh`. Those runs need ports 3001 and 3006 free.
- [ ] `POSTMAN_API_KEY` repo secret is set if you want the PR impact comment.
- [ ] Don't re-ingest the graph between rehearsal and the meeting.

## Opening (1 min)

> "A change can pass its tests, pass CI, and still break another service. I'll show you one, find it, fix it, and then let agents build on what we know."

## Act 1: find what a change breaks

**Where to run it.** Two terminal tabs:

```sh
# Tab 1: Claude Code in an empty folder, so it can't read the demo code. Prompts go here.
mkdir -p /tmp/hc-demo && cd /tmp/hc-demo && claude
```

```sh
# Tab 2: the code. Used in 1.3 and Act 2.
cd healthcare-context-graph-v2   # your clone of the repo
git switch main
```

Claude Code must be signed in to the Postman team that holds the graph. Approve the Postman tool if it asks.

### 1.1 Show the PR
Open https://github.com/philipkang-io/healthcare-context-graph-demo/pull/1

- `patient_id` becomes `id`; `contact` becomes `contact_methods[]`.
- CI is green.

Say: "Would you merge this?"

### 1.2 Ask what the endpoint affects
Prompt (Tab 1):
> Using only the Postman Context Graph: What services and topics would be affected if I change GET /api/v2/patients/:patient_id?

While it runs (about 1 min), ask discovery question 1.

Show: the three direct callers, `hc-appointments-service`, `hc-lab-orders-service` and `hc-pharmacy-service`.

Say: "These three keep working. But patient data also travels as events, so let's ask who consumes `patient.updated`."

Watch for (answers differ between runs):
- `billing-service` or `lab-orders-service` without `hc-`: another project in the team-wide graph.
- `hc-appointments-service` under `patient.created`: a leftover from the first commit. It consumes nothing.
- "Will be affected" or "potentially breaking": it depends on the fields read. PR #1 breaks none of the three.
- `hc-ehr-service` may not be mentioned. That is fine; 1.3 reveals it.

### 1.3 Follow the event (the reveal)
Prompt (Tab 1, same session):
> Using only the Postman Context Graph: Which services consume patient.updated from hc-patients-service, and which fields do they read?

While it runs, ask discovery question 2.

Show: `hc-ehr-service` and `hc-analytics-service`. The graph does not record which fields each one reads. If the answer guesses, don't present the guess as fact.

Say: "The graph tells us who consumes it. The code tells us what they read."

Then in Tab 2:

```sh
cat -n services/hc-ehr-service/src/consumer.js | sed -n '5,16p'
```

Point to lines 6 and 10 (`patient.patient_id`) and line 13 (`patient.contact.preferred_channel`). The PR renames the first and replaces the second.

Say: "EHR stops updating its demographics cache. Nothing errors. No collection or unit test covers that path."

**If asked about other callers:** EHR, Billing and Notifications call Patients through `/summary`. The branch keeps the summary's shape.
**If stale names appear:** unprefixed `patients-service` and `appointments-service` are leftovers from the first commit.

### 1.4 Optional: landscape
Use Steps 1 and 3 of `DEMO_SCRIPT.md` if they ask what else is in the graph. `appointment.cancelled` has no subscriber.

## Act 2: fix it and test it

Approach: make EHR accept both payload shapes. That fix would ship first, then the breaking change is safe. In the demo, show that order but don't merge: the fix stays on `act2/ehr-accepts-both-patient-shapes`.

What the branch changes for this act:
- `services/hc-ehr-service/src/consumer.js`: reads `id` or `patient_id`; takes the channel from the preferred `contact_methods` entry (`phone` maps to `voice`) or from `contact`.
- `services/hc-ehr-service/test/events.test.js`: feeds old and new patient events to the handler.

Live, from the repo root with a clean `main`:

1. Bring in the test only and run it against the current consumer.

```sh
git switch --detach main
git checkout act2/ehr-accepts-both-patient-shapes -- services/hc-ehr-service/test/events.test.js
(cd services/hc-ehr-service && node --test test/events.test.js)
```

Expect: 5 tests, 1 pass (old shape), 4 fail (new shape).

2. Apply the fix and run it again.

```sh
git checkout act2/ehr-accepts-both-patient-shapes -- services/hc-ehr-service/src/consumer.js
(cd services/hc-ehr-service && node --test test/events.test.js)
```

Expect: 5 pass, 0 fail.

Say: "The graph told us where the missing test was. This fix merges first, then the payload change is safe."

3. Reset.

```sh
git restore --source=HEAD --staged --worktree services/hc-ehr-service
git switch main
```

Value: a consumer break is caught before merge instead of in production.

## Act 3: change a feature and test an outage (video #5)

Design:
- `PATCH /api/v2/patients/{patient_id}` already updates phone and channel. Add a confirmation when `contact` changes.
- New: `POST /api/v2/notifications/confirmations`. Patients passes phone and channel, so Notifications does not call back.
- Retry up to 3 times on 500, 429 and network errors. No retry on 400.
- If it still fails, keep the update and return 200 with `confirmation_warning`.
- Repeat of a successful update sends nothing. Repeat after a failure sends only the confirmation.
- A `PATCH` that changes nothing publishes no events.
- 502, 503 and 504 are not retried.

**Live: show the built branch.** Don't build it in the meeting. Ports 3001 and 4010 must be free.

### 3.1 The dependency cycle
Prompt (Tab 1):
> Using only the Postman Context Graph: In the healthcare-context-graph-demo repo, which HTTP dependencies exist between hc-patients-service and hc-notifications-service, in both directions? If hc-patients-service started calling hc-notifications-service, would that create a dependency cycle?

Expect (about 20 s): Notifications already calls Patients (`/preview` to `/summary`), so this makes a two-way dependency. The graph recommends an event instead. It may add that there are no cycles today, so this would be the first.

Watch for: "could recurse indefinitely". Not in this design: the confirmations route never calls Patients back.

Say: "We chose a direct call to get an immediate result. An event is the looser option. The point is you decide that before the code exists."

The answer describes `main`, where Patients does not call Notifications yet.

### 3.2 Notifications healthy
Tab 2:

```sh
git switch act3/contact-change-confirmation
bash scripts/run-contact-simulation.sh
```

Expect: 7 assertions, 0 failed, then `1 201`.

Say: "Two identical changes, one confirmation. The patient isn't messaged twice."

### 3.3 Notifications down

```sh
bash scripts/run-contact-simulation.sh outage
```

Expect: 7 assertions, 0 failed, then `8 500`: two requests, 4 attempts each. The passing assertions mean the warning appeared.

Say: "Notifications is down, the update isn't lost, and the caller is told."

Also say: "These checks ran against stand-ins. They show behavior, not proof that the real integration works."

In both runs, `confirmation recorded once` prints with no result. It needs the real service and is skipped.

Then reset:

```sh
git switch main
```

**If asked**
- "What about a 503?" It is not retried. The design covers 500, 429 and network errors.
- "Can a patient get two confirmations?" Yes, if one times out after it was recorded. There is no idempotency key.
- "What if it hangs?" The request took 9.5 s before returning the warning.

Don't claim: patient-only access control. The repo has no authentication.

### Recording video #5 (building it live)
Run this on a new branch from `main`. It has not been rehearsed as a single prompt, and it would save a second copy of the collection to the workspace.

> Add a confirmation when a patient's contact details change in hc-patients-service. Use the Context Graph to check hc-notifications-service and existing dependencies, tell me about any dependency cycle before writing code, then build against a local simulation and save the tests to the workspace in a new collection.

## Act 4: hand off between agents (video #6)

**Live: show the built branch.** Don't build it in the meeting. Ports 3006 and 4010 must be free.

### 4.1 What the first agent left
In the Postman workspace, open:
- spec `hc-billing-service invoice review` (the contract)
- collection `hc-invoice-review` (tests; the description holds the results and open issues)
- simulation `invoice-review` (stand-ins for Patients and Appointments)

Show the two prompts:

Agent A:
> Add GET /api/v2/invoices/{invoice_id}/review to hc-billing-service, returning the invoice with patient and appointment details. Use the Context Graph for dependencies, build against a local simulation, and save the contract, tests and results to the workspace.

Agent B, a new session:
> Add approve and deny actions to invoice review in hc-billing-service and notify the patient. Use what is in the workspace: contract, collection, simulation and results. Extend them and save back.

Say: "The second agent started from tested work, not from a blank page."

The workspace shows the finished state, with both agents' work. Agent B was run as a fresh agent with only its prompt.

What it built:
- `POST /api/v2/invoices/{invoice_id}/approve` and `/deny`. Deny requires a `reason`.
- A second decision returns 409 `already_reviewed`.
- `invoice.approved` and `invoice.denied`, consumed by `hc-notifications-service`.
- If the event can't be published, the decision is kept and the response carries `notification_warning`.

### 4.2 Run it
Tab 2:

```sh
git switch act4/invoice-review
bash scripts/run-invoice-review-simulation.sh
```

Expect: 23 assertions, 0 failed, then `8 200`.

```sh
bash scripts/run-invoice-review-simulation.sh outage
```

Expect: 14 assertions, 0 failed, then `1 500`. Review returns 502. Approve and deny still work because they call no other service.

Also say: "These checks ran against stand-ins. They show behavior, not proof that the real integration works."

Then reset:

```sh
git switch main
```

**If asked**
- "Who can approve?" Anyone who can reach billing. There is no authentication.
- "What if Patients hangs?" Review has no timeout and waits.
- "What if Kafka is down?" The patient is not notified, and the event is not redelivered.
- "Is notification delivery tested?" In process only, with no real broker.

### Recording video #6 (building it live)
- Remove the saved spec, collection, simulation and mocks from the workspace first, or Agent A will find the feature already built. Copies are on `act4/invoice-review`.
- Start a new branch from `act2/ehr-accepts-both-patient-shapes`, which has the billing error handling.
- Run the Agent A prompt, then the Agent B prompt in a new session. Agent A has not been run as a single prompt.

## Close (2 min)

| We showed | What it means for you |
|---|---|
| A change passed CI and broke a consumer | Green pipelines don't show cross-service impact |
| The graph pointed to the gap | Find consumers before merge |
| Failure behavior tested locally | Fewer surprises at integration |
| Work handed between agents | Less repeated discovery |

Next step to ask for: "Pick two repos where one depends on the other. We index them and run the blast-radius question on your code."

Don't quote time or cost savings unless the customer gives you their numbers.

## Reset between runs

From the repo root, on any branch:

```sh
git show main:scripts/reset-demo.sh | bash
```

Expect: `READY.` It stops leftover demo processes, undoes the Act 2 changes, returns to `main`, and checks the branches and PR #1. It stops with `NOT READY` if you have other uncommitted work. It doesn't change the workspace or GitHub.

- Then start a new Claude Code session in Tab 1.
- Services are left stopped. Data is in memory, so each start is fresh.
- Never merge demo work into `main`. Build Acts 3 and 4 on their own branches.
- Keep new requests in new collections so Act 1 assets stay unchanged.

## Appendix: run notes

Background only. Not needed during the meeting.

### Prompt 1.2

Observed 2026-12-25 (about 20 s):
- Direct callers: `hc-appointments-service`, `hc-lab-orders-service`, `hc-pharmacy-service` (confidence 0.95).
- `patient.updated` subscribers: `hc-ehr-service`, `hc-analytics-service`. `audit.event`: `hc-analytics-service`.
- **One wrong edge:** `hc-appointments-service` is listed as a subscriber of `patient.created`. It consumes nothing. This is a leftover from the first commit, now shown under the `hc-` name. If asked, say so.
- The answer says all three callers "will be affected" if the endpoint changes. Don't repeat that: it depends on which fields change.

Also run in Claude Code (presenter's run, 1 min 7 s):
- Same three direct callers. No outside services and no wrong edge.
- It followed the topics the *callers* publish (to `hc-notifications-service` and `hc-analytics-service`), not the `patient.*` topics. `hc-ehr-service` is not mentioned.
- It says to treat any removed or renamed field as potentially breaking. On `main`, appointments reads only `status`; lab-orders and pharmacy only check that the patient exists. PR #1 breaks none of them.

### Prompt 1.3

Observed 2026-12-25 (about 45 s):
- Publisher `hc-patients-service` (`PATCH /api/v2/patients/:patient_id`). Subscribers `hc-ehr-service` and `hc-analytics-service`, with handler files and lines.
- Payload fields listed, including `patient_id` and `contact`.
- **No per-consumer fields.** The graph says it did not record them. What it offers instead is inference; don't present it as fact. For example, it guesses `hc-analytics-service` reads `patient_id`; on `main` that handler only counts events.

Also run in Claude Code (presenter's run):
- A table of both consumers with handler lines (`hc-ehr-service` `consumer.js:49`, `hc-analytics-service` `consumer.js:48`), fields read "Not recorded".
- It says the payload schema is what gets published, not what consumers use, and offers to read the handlers. It added no guesses.
