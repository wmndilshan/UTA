# Live API Autonomous E2E — Phase 19 (Milestone E)

## What ran

Frozen dataset cases `api-workshop-billing-defective` and `api-workshop-billing-healthy`.
Objective given verbatim:

> Test the billing API against its README: quotes, parts, customers and orders.

Each trial is a real public CLI command:

```bash
node --liftoff-only --import tsx apps/cli/src/main.ts investigate <workspace> \
  --objective "Test the billing API against its README: quotes, parts, customers and orders." \
  --url <fresh loopback server for the built variant> --api-mutations --json
```

`<workspace>` is a digest-verified copy of the built variant in a fresh `/tmp` directory
outside every git repository (so source/route discovery reads the application's own source
only; the copy has no labels or evaluator files). Every trial: keyless (`UTA_ENV_FILE` empty),
isolated network namespace (loopback only), fresh seeded database, 250 ms latency.
Official after-fix set: 5 defective + 5 healthy CLI trials on sources digest `2d0e6a40…`,
preserved in `.runs/defect-benchmark/trials/api-workshop-billing-{defective,healthy}--t{1..5}--cli/`.

## After-fix results (identical across 5 trials per variant)

| Measure | Defective | Healthy control |
|---|---|---|
| Routes discovered | 11 | 11 |
| Probes executed per trial | 22 | 22 |
| Probe outcomes | 13 passed, 4 failed, 5 inconclusive | 17 passed, 0 failed, 5 inconclusive |
| Defect predictions | 4 findings (2 CONFIRMED, 2 SUSPECTED) | 0 findings (1 inconclusive note in summary, no prediction) |
| Wall time | 11.8–12.3 s | 11.5–11.7 s |
| Regression replay scripts written | 4 `api_regression_*.test.js` | none (no failing probes) |
| Defect score | TP 4, FP 0, FN 1, precision 100%, recall 80% | 0 predictions, 0 FP |

### Defective findings (same four every trial)

| Confidence | Business rule | Request | Detail |
|---|---|---|---|
| CONFIRMED | `persistence` | `POST /api/orders` | created record `o3` is absent after a 201: `GET /api/orders/o3` answered 500 and `GET /api/orders` does not list it |
| SUSPECTED | `not_found` | `GET /api/orders/999999` | server error 500; expected one of 404/400/401/403 |
| SUSPECTED | `numeric_boundary` | `POST /api/parts` | accepted a negative value for `unitPrice`: answered 201 (negative price accepted) |
| CONFIRMED | `arithmetic_total` | `POST /api/quotes` | total = 110, expected 100 from subtotal + tax − discount |

Each finding carries its request sequence and check (`probe.requests`, `probe.check`) and the
report preserves all 22 probe outcomes in `apiTesting.probes[]`.

### Inconclusive probes (5; honest, not counted as predictions)

`POST /api/customers` numeric negative (no numeric field exists on a customer),
`POST /api/orders` numeric negative (server-computed stored values not fairly negatable),
`POST /api/parts` read-back by id (no by-id route; listed by `GET /api/parts`),
`POST /api/quotes` read-back and numeric negative (no stored record to model a body on).
Their outcome is recorded as `incomplete` with the reason; they never become findings.

### Not detected (recall gap, disclosed)

`billing-ship-leaves-status-new` (`record_state` on `POST /api/orders/:id/ship`): the handler
answers honestly with status `new` and the stored record also says `new`, so the generic
record-state probe (reported vs stored) agrees. Detecting it needs the application's
contract expectation that shipping changes status to `shipped`, which the keyless probe
model does not assume. This is a **legitimate false negative**: 4 of 5 seeded defects found.

## Required capability check (Milestone E)

| Required capability | Verified on the live app? | Evidence |
|---|---|---|
| Route discovery | yes | 11 routes discovered from the app source, including templated `:id` routes and the action route `/api/orders/:id/ship` |
| Nested route handling | yes | action route identified (`isActionRoute`) and probed with real record ids (`record_state` probe) |
| Supported method discovery | yes | probes issued per method/path with templated ids: GET collections and ids, POST creates, POST quotes/ship (22 probes) |
| Input validation | partial | numeric-boundary probe works on `POST /api/parts` (found negative `unitPrice`); customers/quotes have no numeric field modelled → inconclusive |
| Response verification | yes | status-class checks, arithmetic invariant (`subtotal + tax − discount`), not-found check, create-then-read |
| Stateful CRUD | partial | create → read-back (`persistence`) works on orders (found the defect); read-back by id unavailable for parts (inconclusive) |
| Business-rule testing | yes (README rules) | totals arithmetic, negative price acceptance, unknown-id 404, create persistence; ship-transition rule not inferred |
| Error handling | yes | `GET /api/orders/999999` 500 found instead of 404 |
| Data consistency | yes | read-back vs listing vs reported state compared |
| Healthy controls | yes | 0 findings, 17 passed, 0 failed on the healthy build |

## Before → after (same cases, labels, environment)

| Metric (api-workshop-billing-defective, 5 trials) | Before fix | After fix |
|---|---:|---:|
| Findings per trial | 4 (3 suspected api_contract + 1 confirmed) | 4 (2 CONFIRMED, 2 SUSPECTED, with rule + request) |
| True positives | 10 | 20 |
| False positives | 10 | 0 |
| False negatives (of 25) | 15 | 5 |
| Precision | 50% | 100% |
| Recall | 40% | 80% |
| F1 | 44.4% | 88.9% |
| Healthy control findings | 5 (1 per trial) | 0 |
| Regression scripts per defective trial | 4 (one replay failed on both variants) | 4, all RED on defective / GREEN on healthy (see `REGRESSION_RED_GREEN_VERIFICATION.md`) |

## Artifacts and evidence

- Preserved reports: `.runs/defect-benchmark/trials/api-workshop-billing-*-cli/investigation-report.json`
  (with `environment: { workspaceRoot: /tmp/…, node: "v24.15.0" }`, `apiTesting.probes`,
  `apiTesting.findings`, `artifacts[]`).
- Replay scripts: `.runs/defect-benchmark/trials/api-workshop-billing-defective--t{1..5}--cli/runs/…/regressions/…/api_regression_{1..4}.test.js`.
- Independent RED/GREEN run: `.runs/defect-benchmark/red-green/after-fix/api-workshop-billing-defective/`.
- Score: `.runs/defect-benchmark/scores/after-fix/scores.md`.

Reporting gap: the API investigation emits JSON + replay scripts, but no HTML/JUnit report;
only autonomous sessions (web/Android) emit `report.html`/`junit.xml`/`index.html`.
