# Production Qualification Report — Universal Testing Agent

Independent Production Qualification, controlled seeded functional QA benchmarking, live
CLI/MCP/API/Web execution, defect accuracy, reliability, HITL, regression proof and release
qualification. Phase outcome: **`PHASE19_VERIFIED_WITH_LIMITATIONS`**.

---

## A. Executive Summary

**What UTA actually demonstrated (with preserved evidence):**

- Real, autonomous, keyless execution of the public CLI against two new applications — a web
  SPA (`web-lendlog`) in real Chromium and an HTTP API (`api-workshop-billing`) — inside
  isolated network namespaces with fresh seeded state, zero LLM calls and zero external
  network.
- Web: 5/5 after-fix trials discovered 5 screens and 4 features, generated 13 cases, admitted
  and executed 6 grounded cases per trial (5 passed, 1 assertion failure on the tools table
  sort), reported the real seeded sort defect as **suspected** (reproduced 2/2, regression
  exported), and produced **0 false positives** (baseline: 3 false alarms every trial). Defect
  score: **TP 5, FP 0, FN 35 → precision 100%, recall 12.5%** (baseline: 0 TP, 15 FP).
- API: 5/5 trials discovered 11 routes, ran 22 probes each, found **4 of 5 seeded defects**
  (persistence on `POST /api/orders`, unknown-id 500, negative unitPrice accepted, quote total
  ignoring discount), reported **0 false positives** (baseline 1/trial), precision **100%**,
  recall **80%**, with 5 probes honestly `inconclusive` and the 5th defect (ship leaves status
  `new`) a legitimate false negative.
- Healthy controls: 0 findings on 5 web + 5 API CLI trials and 3 web MCP trials (baseline:
  15 + 5 false alarms).
- Regression proof: the exported web Playwright spec `REG-SORT-1.spec.ts` and all four API
  replay scripts fail **RED** on the defective variant and pass **GREEN** on the healthy
  variant, executed independently of UTA with the same script bytes.
- Real MCP over stdio: official SDK client, 62 tools, `autonomous_test` executed 3+3 trials
  whose outcome signatures match CLI exactly (6/6).
- Human-in-the-loop live CLI transcripts: approval required (unattended → BLOCKED), accepted
  (PASSED), rejected (SKIPPED), timeout (safe rejection, added `--approval-timeout`), ambiguous
  target pick/skip, and session resume after intervention.
- Reliability: fixed and live-verified three real defects exposed by evaluation — completed
  cases forgotten across resumed checkpoints (which repeated a state-changing case), a dead
  browser being treated as "all remaining cases executed", and an inaccurate stop reason when
  the scheduler deferred every case for lack of time. Resume now skips completed cases across
  repeated stops, and a dead driver stops with `driver_lost` keeping untested cases pending.
- Engineering gates green on the final tree: `pnpm check` exit 0 (77 files / 534 tests,
  typecheck + architecture clean), unit suite exit 0 under no external network; fixtures
  unchanged (0/122 files); report-integrity checks 26/26 PASS.

**What UTA did not demonstrate (and is not claimed):**

- No Android or iOS real-device results (Android **BLOCKED**: no device on USB, Wi-Fi endpoint
  unreachable, ScreenBridge not running, no AVDs; iOS unavailable on Linux).
- Not an independently authored or blind benchmark: the applications, rules, defects, labels
  and differential oracles were written by the same author in this phase
  (`controlled_seeded_benchmark`, 13 labels).
- No paid LLM/vision mode run (no authorization): every trial ran keyless (`llmCalls: 0`), so
  LLM planning, cost accounting and token budgets are unit-verified only.
- Web defect recall is low (1/8) and 7/13 generated web cases could not be grounded on the live
  UI; the broad objective reports `partial_objectives` / `objectiveCompleted=false`.
- API has no HTML/JUnit report, no live HITL or MCP path verified, and no checkpoint resume.

**Verdict:** Web and API are **READY_FOR_CONTROLLED_PILOT** within stated restrictions;
Android and iOS are **BLOCKED**; phase outcome **`PHASE19_VERIFIED_WITH_LIMITATIONS`**.

---

## B. Git and Baseline

- Branch `main`, HEAD `6177e22`; nothing staged or committed in Phase 19; pre-existing
  uncommitted work preserved (no reset, no clean).
- Stage 1 gates reproduced: `pnpm check` exit 0 (67 files / 402 tests), `pnpm test:unit` 0,
  `pnpm test:smoke` 0, offline-guard check 0 (`.runs/defect-benchmark/baseline/gates.summary`).
- Pre-fix source snapshot `.runs/defect-benchmark/source-snapshots/before-fix.tar` (138 files) hashes to
  `3a3daf5c…`, matching all 20 baseline trials. Baseline trials preserved in
  `.runs/defect-benchmark/trials-before-fix/`.
- Phase 19 changed 24 production `src` files (+1,307 / −238 lines), plus tests and `eval/defect-benchmark/`.
  Full table and root-cause audit: `BASELINE_AND_EXECUTION_AUDIT.md`.
- Fixtures: 122-file SHA-256 snapshot unchanged before/after official runs.
- Final tree: `pnpm check` exit 0 (77 files / 534 tests; typecheck; architecture 170 modules,
  428 dependencies, no violations); `pnpm test:unit` inside `unshare -n` exit 0 (70 / 478).

## C. Ground-Truth Evaluation

- New frozen dataset `uta-controlled-defect-benchmark` v1.0.0, digest `1e2ba994…`, frozen
  `2026-12-23T15:26:35.859Z` (two **pre-run** refreezes documented in `dataset.json`; none after
  results existed).
- 2 new applications: `web-lendlog` (8 labelled defects) and `api-workshop-billing` (5 labelled
  defects); 17 built variants including per-defect `only-<id>` variants; evaluator-only labels,
  injection manifests, specs and differential HTTP oracles; healthy controls are same source/seed
  without injections.
- Labels validated by differential oracles (`oracle.web.smoke.test.ts` 19 tests,
  `oracle.api.test.ts` 8 tests) and freeze/isolation tests (`dataset.test.ts` 6 tests) inside
  `pnpm check`.
- Isolation: agent receives only the URL + objective (web/MCP) or a digest-checked temp copy of
  the built app source + URL (API); `isolationViolations()` run before every trial; evaluator
  material never referenced by production code; trials are keyless and network-namespaced.
- **Authorship caveat:** same author wrote apps, rules, defects, labels and oracles → controlled
  seeded benchmark, not independent or blind.
- Details: `INDEPENDENT_GROUND_TRUTH_DESIGN.md`, `BENCHMARK_ISOLATION_AND_INTEGRITY.md`,
  `DEFECT_SCORING_VERIFICATION.md`.

## D. Web QA

- Objective: *"Explore this web application, test its important workflows, and report any
  defects you find."* Keyless `autonomous-test -p web --url … --json`, 5 defective + 5 healthy
  trials, sources `2d0e6a40…`.
- Per defective trial: 5 screens (Dashboard, Loans, Members, Tools, Rules), 4 features,
  13 generated → 6 admitted → 6 executed (5 passed; `REG-SORT-1` failed on the column-order
  assertion); 35 assertions; 21 actions; 36–37 s; `partial_objectives`,
  `objectiveCompleted=false` (7 generated cases ungrounded, honestly listed).
- Finding (all 5 trials): suspected `sorting_inaccuracy` — "Column \"Name ↑\" says ascending
  but its rows are not in that order" at `#/tools`, confidence 0.6; reproduced 2/2 by the
  defect investigation (category `application_defect`).
- Healthy per trial: 5/5 cases passed, 31 assertions, 0 defects, 19–21 s.
- Fixed were: goal parsing, grounded create/search cases from observed UI, sort oracle using the
  header's stated order and correct screen location, no-op detector ignoring typed data,
  honest completion/coverage, and the Playwright `columnSorted` export (direction + locator).
- Gaps: recall 1/8; 7/13 cases ungrounded (update/delete/category filter/sort/negative/metamorphic
  cases); feature "tables" reported untested despite the sort case reading a table.
- Details: `BLIND_WEB_QA_EVALUATION.md`.

## E. API QA

- Objective: *"Test the billing API against its README: quotes, parts, customers and orders."*
  `investigate <temp workspace copy> --objective … --url … --api-mutations --json`, 5+5 trials.
- Defective per trial: 11 routes, 22 probes (13 passed, 4 failed, 5 inconclusive), 4 findings
  (same each trial): `persistence POST /api/orders` (CONFIRMED), `not_found GET /api/orders/999999`
  (SUSPECTED), `numeric_boundary POST /api/parts` (SUSPECTED), `arithmetic_total POST /api/quotes`
  (CONFIRMED), each carrying method/path/rule/detail/replayable probe; 4 replay scripts; ~12 s.
- Healthy per trial: 17 passed, 0 failed, 5 inconclusive, 0 findings.
- Not detected: `billing-ship-leaves-status-new` (reported == stored state; needs contract
  expectation) — disclosed false negative; 5 inconclusive probes documented with reasons.
- API investigation reports JSON + replay scripts but no HTML/JUnit; no resume; no live HITL
  or MCP API scenario.
- Details: `LIVE_API_AUTONOMOUS_E2E.md`.

## F. Android + ScreenBridge

- **BLOCKED.** `adb devices -l` empty; requested Wi-Fi endpoint `192.168.1.5:5555` → `No route
  to host`; `adb mdns services` empty; ScreenBridge `127.0.0.1:3210` → connection refused;
  `~/.android/avd` absent / `emulator -list-avds` empty; `/dev/kvm` present but no AVD created
  (not authorized; would not be the requested physical TECNO KL4).
- Wireless ADB untouched; no personal apps touched; no device operation attempted.
- ScreenBridge/adb Android code remains CONTRACT_TESTED_ONLY (`screenBridge.test.ts`,
  `uiautomator.test.ts`, `adbErrors`/`mobileCrash` tests pass in `pnpm check`).
- Evidence: `.runs/defect-benchmark/stage6/android-host-check.txt`; details in
  `ANDROID_SCREENBRIDGE_QUALIFICATION.md`.

## G. MCP

- Real stdio execution with the official MCP SDK client: server spawned from
  `apps/mcp/src/main.ts`, `tools/list` advertises 62 tools (including `autonomous_test`),
  `tools/call autonomous_test` ran 3 defective + 3 healthy web trials with `isError:false`,
  `timedOut:false`, full session report.
- CLI vs MCP outcome signatures match 6/6 (cases, statuses, defects, exports, assertions,
  LLM calls, generated counts, screens). MCP trial records exit 0 when the tool call succeeds
  (CLI exits 1 for incomplete objective) — wrapper convention only; report content identical.
- Fixed MCP defect: server no longer treats its cwd as an implicit workspace; QA tooling is
  opt-in via `UTA_WORKSPACE_ROOT` (tests in `apps/mcp/test/workspace.test.ts`).
- Not verified: API investigation over MCP (tools exist in the catalogue only);
  Android over MCP (blocked).
- Details: `CLI_MCP_EXECUTION_PROOF.md`.

## H. Defect Accuracy

Frozen labels, preserved scorer `packages/adapter-web/test/defectScorer.ts`, dataset digest
`1e2ba994…`; each trial scored as its own app instance; `score.ts` separates baseline and
after-fix roots and scores only CLI trials.

| Case (5 trials) | TP | FP | FN | Dup | Healthy findings | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| web-lendlog-defective — before | 0 | 15 | 40 | 0 | 0 | 0.0% | 0.0% | 0.0% |
| web-lendlog-defective — **after** | 5 | 0 | 35 | 0 | 0 | **100.0%** | **12.5%** | 22.2% |
| web-lendlog-healthy — before | 0 | 15 | 0 | 0 | 15 | n/a | n/a | n/a |
| web-lendlog-healthy — **after** | 0 | 0 | 0 | 0 | 0 | n/a | n/a | n/a |
| api-workshop-billing-defective — before | 10 | 10 | 15 | 0 | 0 | 50.0% | 40.0% | 44.4% |
| api-workshop-billing-defective — **after** | 20 | 0 | 5 | 0 | 0 | **100.0%** | **80.0%** | 88.9% |
| api-workshop-billing-healthy — before | 0 | 5 | 0 | 0 | 5 | n/a | n/a | n/a |
| api-workshop-billing-healthy — **after** | 0 | 0 | 0 | 0 | 0 | n/a | n/a | n/a |

Unsupported metrics: none claimed. Recall is measured on only 13 seeded labels in a controlled
benchmark — not a representative production precision/recall estimate. The web sort finding is
SUSPECTED (0.6), counted as a prediction by the frozen rules and never presented as confirmed.
Scorer verification: 36 tests incl. all 12 Milestone-C edge cases, isolated from ground-truth
leaks (`groundTruthIsolation.test.ts` 4 tests). Historical Phase 7/8/9 claims not reused.
Details: `DEFECT_SCORING_VERIFICATION.md`, `DEFECT_FALSE_POSITIVE_ANALYSIS.md`.

## I. Healthy Controls

- Web healthy (5 CLI + 3 MCP): 0 findings, 0 false alarms, 5/5 cases passed per trial,
  31 assertions, 0 LLM calls. Before fix: 3 false alarms every trial (15 in 5).
- API healthy (5 CLI): 0 findings, 0 false alarms, 17 passed / 0 failed / 5 inconclusive
  probes per trial. Before fix: 1 false alarm every trial (5 in 5).
- No healthy control trial was blocked, timed out or errored; CLI exit 1 on healthy is due to
  truthful `objectiveCompleted=false`, not an AUT defect or infrastructure failure.
- Details: `HEALTHY_CONTROL_EVALUATION.md`.

## J. Regression Proof

- Web official artifact `REG-SORT-1.spec.ts` (sha `728fdbc1f398…`) from trial t1, unchanged:
  **RED** on defective (assertion failure, 0 passed / 1 failed) and **GREEN** on healthy
  (1 passed / 0 failed), run by Playwright's runner in a scratch dir with fresh servers.
- API official artifacts `api_regression_{1..4}.test.js` (from trial t1), unchanged: all four
  **RED** on defective (0 passed / 1 failed) and **GREEN** on healthy (1 passed / 0 failed)
  by `node --test --test-reporter=tap`.
- Infrastructure failures are classified separately and never counted as RED.
- A bug in the exported column check (inverted direction and wrong header locator) was found by
  this independent replay, fixed, unit-tested and only then used for the official run —
  recorded as a failed first attempt, not counted as verified.
- Android: **BLOCKED**, no artifact claimed.
- Details: `REGRESSION_RED_GREEN_VERIFICATION.md`.

## K. Reliability

- Repeatability: 26/26 official trials completed, 0 blocked/timeout/error; identical outcome
  signatures across 5 web-defective, 5 web-healthy, 5 API-defective, 5 API-healthy, 3+3 MCP
  trials; 0 LLM calls; sources/dataset digests constant.
- Budgets: `budget_exhausted_cases`, `budget_exhausted_time` (fixed inaccurate
  `partial_objectives`), `budget_exhausted_actions`, `budget_exhausted_llm_calls`,
  `budget_exhausted_cost`; keyless mode ignores LLM/cost limits (nothing can be spent);
  narrow objective `"Find bugs and report defects"` completes with `objectiveCompleted=true`
  only when its predicate is satisfied; budget stops never claim completion.
- Resume: completed cases accumulate across checkpoints (fixed); a 3-step stop/resume/stop/resume
  ran the state-changing `CRUD-01-CREATE-VERIFY` exactly once; pending (including deferred)
  cases are recorded and resumed.
- Cancellation / failure recovery: SIGTERM/browser loss now stops with `driver_lost`, records
  the errored case as not completed, keeps remaining cases pending, and a resume finishes them
  (verified live: one passed case, one errored, 5 pending → resume ran the remaining, finding
  the sort defect).
- Scheduling quality (web defective trial): 13 generated / 6 admitted / 6 executed / 0
  deferred / 0 recovery retries / 35 assertions / 0.95 s wall per verified assertion (computed);
  all admitted cases executed (100%).
- Reliability targets: healthy-workflow completion 100%, admitted-case execution 100%,
  precision 100% (with the representativeness caveat), 0 unauthorized destructive actions,
  0 false completion claims, 0 repeated mutations on resume.
- One scratch trial hung at startup before official runs; set aside and retried; no official
  recurrence. One earlier scratch API trial was contaminated by a workspace inside UTA's git
  repo; fixed by relocating the workspace and the trial was superseded.
- Performance/comparison (Milestone R): the controlled before/after comparison on the identical
  frozen dataset, labels and environment is the only valid comparison made; no prior
  Phase 17/18 run used this dataset, so no improvement percentage against Phase 17/18 is
  claimed (descriptive only). Raw before/after measures are in the tables above.
- Details: `REPEATED_RUN_RELIABILITY.md`, `SESSION_COMPLETION_AND_RESUME.md`.

## L. HITL

- Live CLI transcripts (`stage9/transcripts/`): unattended destructive → **BLOCKED** (no
  action); approved (`a`) → **PASSED** with `approval: approved by human`; rejected (`r`) →
  **SKIPPED/INCOMPLETE**; timeout (`--approval-timeout 600`) → safe rejection
  `no answer within 600 ms`, **SKIPPED**; ambiguous target unattended → **INCOMPLETE** (false
  self-healing blocked); ambiguous target with human picking 2 → **PASSED** with
  `human-selected target`; skip → **INCOMPLETE**.
- Added `--approval-timeout <ms>` (per-request deadline, safe defaults from
  `safeDefaultAnswer`); silence never approves anything.
- Session resume after intervention and fresh observation verified via graph tests + live
  resume (human selection re-resolved against the current snapshot; pending cases re-observe).
- Details: `HITL_E2E_VERIFICATION.md`.

## M. Gate Results

| Command | Exit | Result |
|---|---:|---|
| `pnpm check` (final) | 0 | typecheck clean; `✔ no dependency violations found (170 modules, 428 dependencies cruised)`; 77 test files, 534 tests passed |
| `pnpm lint:arch` (final) | 0 | same dependency check |
| `unshare -n -r bash -c 'ip link set lo up && exec pnpm test:unit'` | 0 | 70 files, 478 tests passed with no external network |
| `node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label after-fix` | 0 | table in section H |
| `… score.ts --label before-fix` | 0 | identical to original baseline scores |
| `red-green.ts web-lendlog-defective 1 --label after-fix` | 0 | 1 script RED defective / GREEN healthy |
| `red-green.ts api-workshop-billing-defective 1 --label after-fix` | 0 | 4 scripts RED defective / GREEN healthy |
| `python3 eval/defect-benchmark/harness/reportIntegrity.py <all after-fix>` | 0 | 26 PASS, 0 FAIL |
| fixture SHA-256 comparison | – | 0 changed of 122 files |
| `git status --porcelain` before/after official runs | – | unchanged except added audit docs; nothing staged |

Baseline gates (Stage 1): `pnpm check` 0, `pnpm test:unit` 0, `pnpm test:smoke` 0, offline
check 0. Opt-in `test:live` / `test:benchmark` / `check:all` were not run (no paid
authorization; unrelated historical benchmarks not reused).

## N. Remaining Limitations

1. **Android + ScreenBridge BLOCKED** — no device attached/reachable, no ScreenBridge listener,
   no AVDs; no live Android evidence; no Android HITL/resume/regression.
2. **iOS BLOCKED/UNSUPPORTED** — no macOS/iOS runtime; no iOS result.
3. **Controlled authored benchmark** — 13 seeded defects, same author for apps and labels; not
   independent or blind; no general precision/recall claim.
4. **Low web recall (12.5%) and grounding gap** — 7 of 13 generated web cases skip as
   ungrounded; update/delete/filter/sort/negative/metamorphic flows not exercised; feature
   coverage looks 3/4.
5. **API recall gap (4/5)** — ship-state rule not inferred; 5 probes inconclusive by design
   (no numeric field / no by-id route / no stored quote body).
6. **Keyless mode only** — no paid LLM/vision run; cost/token/LLM-budget behaviour unit-tested
   with mocked tiers only. Real-world LLM repeatability unmeasured.
7. **Reporting gaps** — session report lacks an embedded environment block and a dedicated
   warnings array (signals live in subgoal `blockerReason`, `skippedReasons`, schedule
   deferrals); API investigation has no HTML/JUnit; resumed session export covers only that
   session's executed cases.
8. **Platform coverage** — API HITL and API-over-MCP are contract-tested only; API resume
   unsupported; web HITL verified on the controlled fixture rather than the seeded app.
9. **In-flight interruption** — a case running when the process is killed is retried on resume;
   partial intra-case mutations are not rolled back.
10. **Isolation is procedural + network-namespace**, not container/VM-level; labels reside in
    the same repo (`eval/defect-benchmark/evaluator`) though never passed to the agent and checked
    unreachable in agent-visible content.
11. **Phase 17/18 historical performance** is not compared numerically (different datasets and
    defective historical scorers); only the controlled before/after comparison is used.

## O. Final Release Verdict

| Scope | Classification |
|---|---|
| Web (keyless, authorized apps, loopback, disposable state) | **READY_FOR_CONTROLLED_PILOT** |
| API (authorized workspace, disposable seed, `--api-mutations`) | **READY_FOR_CONTROLLED_PILOT** |
| Android + ScreenBridge | **BLOCKED** |
| iOS | **BLOCKED** (no compatible runtime) |

**Phase 19 outcome: `PHASE19_VERIFIED_WITH_LIMITATIONS`.**

Qualified within the restrictions in `RELEASE_QUALIFICATION.md` and
`CONTROLLED_PILOT_RESULTS.md`: keyless deterministic operation on authorized applications with
disposable state and explicit mutation permission; interactive HITL for destructive steps;
treat results as high-precision defect detection with disclosed recall limits, not as full QA
coverage. Not qualified: Android/iOS, paid-LLM mode, production state mutation, or any broader
release classification from this narrow controlled benchmark.

---

## Implementation summary (what changed, all uncommitted)

Production source (24 files, +1,307 / −238): grounded workflow generation and UI oracles
(`goals.ts`, `workflowGenerator.ts`, `testDataGenerator.ts`, `observationGroundedGenerator.ts`,
`businessOracles.ts`, `defectDiscovery.ts`, `core/ui.ts`, `core/assertion.ts`,
`playwrightExporter.ts`, `autonomousSession.ts`, `coverageIntelligence.ts`); API probing and
replay (`tools/api/apiTesting.ts`, `crossLayer.ts`, `investigationEngine.ts`,
`investigation/types.ts`, `playwrightApiRegression.ts`); MCP workspace opt-in
(`apps/mcp/src/main.ts`, `workspace.ts`); HITL timeout (`apps/cli/src/main.ts`,
`apps/cli/src/human.ts`, `humanTimeout.ts`, `runner.ts`). Full table:
`BASELINE_AND_EXECUTION_AUDIT.md`. Tests added/changed are listed there and in
`FINAL_REGRESSION_RESULTS.md`.

## Documentation index (all in this directory)

1. `IMPLEMENTATION_REPORT.md` (this file)
2. `BASELINE_AND_EXECUTION_AUDIT.md`
3. `INDEPENDENT_GROUND_TRUTH_DESIGN.md`
4. `BENCHMARK_ISOLATION_AND_INTEGRITY.md`
5. `DEFECT_SCORING_VERIFICATION.md`
6. `BLIND_WEB_QA_EVALUATION.md`
7. `LIVE_API_AUTONOMOUS_E2E.md`
8. `ANDROID_SCREENBRIDGE_QUALIFICATION.md`
9. `CLI_MCP_EXECUTION_PROOF.md`
10. `DEFECT_FALSE_POSITIVE_ANALYSIS.md`
11. `HEALTHY_CONTROL_EVALUATION.md`
12. `REGRESSION_RED_GREEN_VERIFICATION.md`
13. `SESSION_COMPLETION_AND_RESUME.md`
14. `HITL_E2E_VERIFICATION.md`
15. `REPEATED_RUN_RELIABILITY.md`
16. `REPORTING_ARTIFACT_INTEGRITY.md`
17. `CROSS_PLATFORM_CAPABILITY_MATRIX.md`
18. `CONTROLLED_PILOT_RESULTS.md`
19. `RELEASE_QUALIFICATION.md`
20. `FINAL_REGRESSION_RESULTS.md`
21. `CONTEXT_HANDOFF.md`
