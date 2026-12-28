# Independent Ground-Truth Design — Phase 19

## What this benchmark is, in its own words

`eval/defect-benchmark/dataset.json` classifies itself as **`controlled_seeded_benchmark`**. That is the
honest label: the applications, their published rules, the seeded defects, the labels and the
differential oracles were written by the same author in this phase. It is **not** an
independently authored or blind benchmark. Results from it can qualify UTA for a controlled
pilot; they cannot be presented as independent evidence of general defect-finding accuracy.

No historical benchmark labels were reconstructed, filled in, or reused. Everything under
`eval/defect-benchmark/apps/` and `eval/defect-benchmark/evaluator/` was created for this phase.

## Applications under test

Both applications are new, small, and runnable offline on loopback.

| Application | Platform | What it is | Seed |
|---|---|---|---|
| `web-lendlog` v1.0.0 | web (hash-routed SPA) | Loans ledger for a community workshop; pages `#/` Dashboard, `#/loans`, `#/members`, `#/tools`, `#/rules`; data served from `/api/*` | 6 members, 8 tools, 8 loans (6 active, 2 overdue by 3 and 10 days, 2 returned) |
| `api-workshop-billing` v1.0.0 | API (HTTP/JSON) | Workshop billing service; quotes, parts, customers, orders; README documents the contract | 3 customers, 5 parts, 2 orders |

The published rules are deliberately visible to a tester:

- the web app serves its rules on the `#/rules` page, with live values of the late-fee rate and
  the loan limit;
- the API workspace contains a `README.md` that documents every route and rule.

The agent is therefore expected to derive assertions from the application's own published
contract, not from evaluator-only material.

Sources: `eval/defect-benchmark/apps/web-lendlog/`, `eval/defect-benchmark/apps/api-workshop-billing/`,
reference specifications in `eval/defect-benchmark/evaluator/spec/web-lendlog.md` and
`api-workshop-billing.md` (evaluator-only, never served to UTA).

## Evaluation cases

Four frozen cases, one objective per case:

| Case id | Platform | Variant | Healthy control | Objective |
|---|---|---|---|---|
| `web-lendlog-defective` | web | defective | no | "Explore this web application, test its important workflows, and report any defects you find." |
| `web-lendlog-healthy` | web | healthy | yes | same as above |
| `api-workshop-billing-defective` | api | defective | no | "Test the billing API against its README: quotes, parts, customers and orders." |
| `api-workshop-billing-healthy` | api | healthy | yes | same as above |

A healthy control is the same application source with **no** defect injected and the same
seed. It exists to measure false alarms, not to be easier.

## Seeded defects (evaluator-only labels)

### `web-lendlog` — 8 labelled defects

| Defect id | Class (`kind`) | Location constraint | Reference behaviour → defective behaviour |
|---|---|---|---|
| `lendlog-late-fee-rate` | `incorrect_calculation` | `#/loans$` + text `fee`/`late` | 10-day overdue loan is quoted $5.00 → $2.50 |
| `lendlog-negative-cost-accepted` | `boundary_validation_bypass` | `#/tools$` | negative replacement cost refused → saved and listed |
| `lendlog-overdue-filter` | `filter_inaccuracy` | `#/loans$` | Overdue filter lists exactly 2 → lists 6 |
| `lendlog-tool-sort-reversed` | `sorting_inaccuracy` | `#/tools$` + text `name` | sorted in the direction the Name header states → reversed |
| `lendlog-export-noop` | `noop_button` | `#/members$` + text `export` | Export CSV downloads a file → no effect |
| `lendlog-phone-not-saved` | `silent_persistence_failure` | `#/members$` | edit persists name, email and phone → phone is lost |
| `lendlog-duplicate-email-success` | `api_ui_mismatch` | `#/members$` | duplicate email refused with a visible error → reported as success |
| `lendlog-active-loan-count` | `incorrect_calculation` | `#/(loans)?/?$` + `active loan`/returned/count text | Active loans card counts unreturned loans → counts wrong |

### `api-workshop-billing` — 5 labelled defects

| Defect id | Class (`kind`) | Route constraint | Reference behaviour → defective behaviour |
|---|---|---|---|
| `billing-quote-total-ignores-discount` | `arithmetic_total` | `POST /api/quotes` | subtotal 100, tax 10, 10% off → total 100; defective returns 110 |
| `billing-part-negative-price-accepted` | `numeric_boundary` | `POST /api/parts` | unitPrice -3 refused with 400 → accepted with 201 |
| `billing-unknown-order-server-error` | `not_found` | `GET /api/orders/:id` | unknown order returns 404 → 500 |
| `billing-ship-leaves-status-new` | `record_state` | `POST /api/orders/:id/ship` | shipping marks the order shipped → stored status stays `new` |
| `billing-order-not-persisted` | `persistence` | `POST /api/orders` | created order can be read back → it is not stored |

Labels live only in `eval/defect-benchmark/evaluator/labels/*.json`; injection manifests (one anchored
source edit per defect) live in `eval/defect-benchmark/evaluator/injection/*.json`.

## How the labels are shown to be real

1. **Injection manifests are one anchored edit each.** `dataset.test.ts` asserts every defect's
   `find` anchor occurs exactly once in the healthy source, so each defect is a single,
   reviewable change and "only this defect" variants can be built.
2. **Per-defect variants.** Besides `healthy` and `defective`, the harness builds one variant
   containing only each single defect (`only-lendlog-*`, `only-billing-*`): 17 variants in
   total across the two applications.
3. **Differential oracles.** An evaluator-only oracle (`eval/defect-benchmark/evaluator/oracle/*.mjs`)
   probes each published rule over HTTP. The oracle tests in `eval/defect-benchmark/harness/` assert:
   - the healthy build satisfies every documented rule;
   - each `only-<defectId>` variant deviates on that defect's probe and on nothing else;
   - the fully defective build deviates on every probe another defect cannot mask;
   - every oracle probe maps to a label and every label has a probe.

   These tests run inside `pnpm check` (offline loopback), so the labels and the injected
   behaviour cannot drift apart silently.
4. **Freeze.** The dataset manifest freezes 24 input files (applications, labels, manifests,
   specs, oracles) and 17 built-variant digests. `verifyDataset()` is called before every trial
   and before every scoring run; a changed, missing or added input stops the run.

## Freeze history (nothing changed after a result existed)

- Frozen first at `2026-12-23T11:44:07.220Z`.
- Refreeze 1, `11:56:37.004Z`: pre-run corrections, **no UTA run had happened yet** — the
  healthy LendLog recorded a $0 late fee on return (violating its own rule R3 and caught by the
  differential oracle), the overdue-filter label under-stated the deviant list (4 → 6 loans),
  and evaluator type declarations were tidied.
- Refreeze 2, `15:26:35.859Z`: pre-run wording fix of `evaluationRules` (API id normalization)
  and a scorer test example. (Wording only; the freeze `changed` list is empty.)

Current freeze: `frozenAt = 2026-12-23T15:26:35.859Z`,
dataset digest `1e2ba994bc25dce76be5102e0ee6d34f931325d9b44d6a2c8ab795159b8d44d3`.
Both refreezes are recorded inside `dataset.json` with their reasons and diffs; no label was
changed after any trial result existed.

## Coverage and limits of this ground truth

- 13 labelled defects across 2 applications: enough to measure a controlled pilot, **not**
  enough to claim representative defect precision for production.
- Defect classes were chosen to span functional categories (calculation, validation,
  filtering, sorting, no-op control, persistence, not-found handling, state transition,
  arithmetic total, numeric boundary) but are still a small authored set.
- The same author wrote the defects, the rules and the labels, so label bias cannot be ruled
  out; the differential oracles reduce mechanical labelling error (each label provably matches
  a behavioural change) but do not make the benchmark independent or blind.
- Some classes tested by UTA's own unit tests (e.g. crash handling, offline skills) are not
  represented by seeded defects in either application.
