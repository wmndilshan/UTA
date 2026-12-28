# Baseline and Execution Audit — Phase 19

## Repository state at evaluation time

- Branch `main`, HEAD `6177e22` (`feat(autonomy): add scheduling, defect deduplication, session checkpoints, and Phase 18 audits`).
- Nothing was staged or committed during Phase 19. The working tree already carried uncommitted
  work from earlier requests; it was preserved, never reset or cleaned.
- Stage 1 snapshot: `.runs/defect-benchmark/baseline/git-status.before` (73 changed/untracked entries
  before Phase 19 implementation); snapshot before the official after-fix runs:
  `.runs/defect-benchmark/baseline/git-status.official-before` (106 entries). The 33 new entries are
  `eval/` (Phase 19 dataset + harness), this audit directory, and the new production/test files
  listed below. No pre-existing entry disappeared.
- Fixture files: 122 files under `fixtures/` excluding nested `.git` directories; SHA-256
  snapshot at Stage 1 (`.runs/defect-benchmark/baseline/fixtures.all.before`) equals the snapshot taken
  before the official runs (`.runs/defect-benchmark/baseline/fixtures.all.official-before`): 0 changed,
  0 added, 0 missing.
- Existing `.env` was never read or modified: every trial and every live CLI check pointed
  `UTA_ENV_FILE` at an empty file and stripped provider keys. Ambient environment had no
  provider keys. No paid LLM call was made anywhere in Phase 19 (`llmCalls: 0` in every trial).

## Environment

- Node `v24.15.0`, pnpm workspaces, vitest 3.2.7, Playwright 1.64.1 with bundled Chromium.
- Linux x86-64 host (`192.168.1.4/24`); Android SDK installed at `~/Android/Sdk` with no device
  attached (see `ANDROID_SCREENBRIDGE_QUALIFICATION.md`).
- Every evaluation trial ran inside `unshare -n -r` with only loopback (no external network
  possible).

## Stage 1 gates (reproduced before any change)

Recorded in `.runs/defect-benchmark/baseline/gates.summary`:

| Gate | Command | Exit | Duration |
|---|---|---:|---:|
| Full deterministic gate | `pnpm check` | 0 | 125.5 s (67 test files, 402 tests) |
| Unit only | `pnpm test:unit` | 0 | 69.8 s |
| Smoke (Chromium) | `pnpm test:smoke` | 0 | 35.3 s |
| Full gate under no-network check | `pnpm check` with network guard | 0 | 118.8 s |

Logs: `check.log`, `test-unit.log`, `test-smoke.log`, `check-nonetwork.log`.

## Pre-fix frozen baseline

- Source snapshot: `.runs/defect-benchmark/source-snapshots/before-fix.tar` + `before-fix.files`
  (138 production `src/*.ts` files). Its SHA-256 tree digest,
  `3a3daf5c8db78e6c07674358c763190555192fe2e4b61d385a0fdee8d02c39e9`, matches the
  `utaSourceDigest` recorded in all 20 baseline trials.
- Dataset digest `1e2ba994…`, frozen `2026-12-23T15:26:35.859Z`; preserved trials:
  `.runs/defect-benchmark/trials-before-fix/` (4 cases × 5 CLI trials).
- Scoring: `.runs/defect-benchmark/scores/before-fix/scores.md` (original copy:
  `scores.original.{json,md}`), produced by the preserved scorer
  `packages/adapter-web/test/defectScorer.ts`.

### Baseline failures observed (what the audit had to fix)

| Case | TP | FP | FN | Precision | Recall | What happened per trial |
|---|---:|---:|---:|---:|---:|---|
| `web-lendlog-defective` | 0 | 15 | 40 | 0% | 0% | 3 findings every trial, none at a labelled location: `sorting_inaccuracy` reported at `#/` instead of `#/tools`, and two `noop_button` reports ("no effect") for controls that did work |
| `web-lendlog-healthy` | – | 15 | – | n/a | n/a | the same 3 false alarms every trial |
| `api-workshop-billing-defective` | 10 | 10 | 15 | 50% | 40% | 2 TP/trial (`not_found GET /api/orders/:id`, `arithmetic_total POST /api/quotes`); FP: duplicate `status_probe` for the same request + a `required_field` probe on `POST /api/orders/:id/ship` that invented id `1` and called the correct 404 a defect |
| `api-workshop-billing-healthy` | – | 5 | – | n/a | n/a | 1 false alarm every trial |

Additional baseline symptoms:

- Web objective parsing recognised the objective only as `["explore"]` — "test its important
  workflows" and "report any defects" were missed by the goal regexes.
- Web sessions reported `objectiveCompleted = true` and `stoppingReason =
  all_objectives_completed` while a case had failed and 8 of 12 generated cases could not be
  grounded on the live UI.
- Generated create/search cases assumed a shop-like form ("product name/price", `ITEM-…`) that
  did not exist on the LendLog Tools form; no case reached well-grounded outcomes on the actual
  UI.
- Coverage was 0% (coverage lookup keyed by case title instead of key; tags never matched
  categories) and the session reported screens it had not visited.
- The no-op detector compared accessible-tree structure and called working buttons no-ops
  because typed data changes text; the sort oracle did not use the header's stated order and
  mis-attributed location.
- API tester negated server-computed totals (false `arithmetic_total` risk), used a hard-coded
  record id for action routes, and could report the same request twice (probe + cross-layer
  finding) as two findings.

## Phase 19 production changes (source diff against the pre-fix snapshot)

24 production `src` files changed (22 modified, 2 added); +1,307 / −238 lines in total.
Full list (line deltas from `diff` against `.runs/defect-benchmark/source-snapshots/current-diff/`):

| File | +/− | Purpose |
|---|---:|---|
| `packages/control-plane/src/autonomy/goals.ts` | +11/−2 | recognise "find/report … defects" (plurals/phrases) and "test important workflows" in objectives |
| `packages/control-plane/src/autonomy/autonomousSession.ts` | +190/−61 | grounded create/search cases; workflow screen selection; oracle-regression cases; validation-bypass gating; honest `execute-workflows` status (executed & grounded & not budget-cut); honest coverage inputs; LLM cost/call budgets only when a model exists; `budget_exhausted_llm_calls`; scheduler-only budget stop reasons; resume accumulation of completed keys; `driver_lost` handling; remaining-pending checkpoint fields |
| `packages/control-plane/src/autonomy/coverageIntelligence.ts` | +26/−13 | category matching by tag/keywords; `visitedScreens` |
| `packages/control-plane/src/defects/businessOracles.ts` | +122/−30 | text sort oracle; declared sort order from headers; numeric columns only from table columns; no judging of unstated orders |
| `packages/control-plane/src/defects/defectDiscovery.ts` | +22/−1 | no-op detection requires unchanged visible content, same location, no dialog/block/download, not already on the destination page |
| `packages/core/src/ui.ts` | +110/– | `linkDestination`, `sameLocation`, `leadsToCurrentPage`, table column extraction, declared sort order, text orderings |
| `packages/core/src/assertion.ts` | +16/−1 | new deterministic `columnSorted` assertion |
| `packages/testgen/src/workflowGenerator.ts` | +105/−53 | create/search cases grounded in the observed form (fields, submit control, search box/rows); auth case only with supplied credentials |
| `packages/testgen/src/testDataGenerator.ts` | +3/– | whole-number data for count-like fields |
| `packages/testgen/src/observationGroundedGenerator.ts` | +27/– | skip nav controls that lead to the current page; `openScreenStep`, `formRichness` |
| `packages/testgen/src/playwrightExporter.ts` | +33/−2 | `columnSorted` export (visible header text, tolerant orderings, correct direction); `AUT_BASE_URL` override for replays |
| `packages/tools/src/api/apiTesting.ts` | +382/−40 | templated `:id` probes; action-route record-state probe; create-then-read persistence probe; numeric-boundary probe; replayable probe records; recorded request/response checks; per-probe salts |
| `packages/control-plane/src/api/crossLayer.ts` | +33/−12 | findings carry request/rule/detail/probe; one finding per probe (deduped) |
| `packages/control-plane/src/api/playwrightApiRegression.ts` | +82/−3 | standalone `node:test` replay scripts for API probes (`AUT_BASE_URL`), no UI script for probe findings |
| `packages/control-plane/src/investigation/types.ts` | +23/−1 | report carries structured API finding + probes |
| `packages/control-plane/src/investigation/investigationEngine.ts` | +21/−1 | passes structured probes/findings into the report |
| `packages/control-plane/src/index.ts` | +1 | export `safeDefaultAnswer` |
| `packages/control-plane/src/runner.ts` | +2/−7 | reuse `safeDefaultAnswer` for unattended answers |
| `apps/cli/src/main.ts` | +13/−3 | `--approval-timeout <ms>` on `run` and `autonomous-test` |
| `apps/cli/src/human.ts` | +54/−7 | per-request approval/prompt timeout with safe fallback |
| `apps/mcp/src/main.ts` | +4/−1 | workspace for QA tooling only when `UTA_WORKSPACE_ROOT` is set |
| `apps/mcp/src/workspace.ts` (new) | new | `workspaceRootFromEnv` |
| `packages/control-plane/src/humanTimeout.ts` (new) | new | shared safe default answers |
| `packages/testgen/src/index.ts` | +2 | export new observation helpers |

Tests added: `packages/core/test/location.test.ts`, `columnSorted.test.ts`,
`packages/control-plane/test/autonomousDefectEvaluation.test.ts`, `apiProbes.test.ts`,
`apps/mcp/test/workspace.test.ts`, `apps/cli/test/human.test.ts`,
`packages/testgen/test/groundedOnObservedUi.test.ts`, `eval/defect-benchmark/harness/*.test.ts`
(dataset, differential oracles, isolation).

Existing test assertions changed in this phase (disclosed, none weakened to hide a defect):

- `packages/control-plane/test/autonomousSession.test.ts` — runner mock strips model tiers;
  budget tests declare `spendCapable` tiers where the LLM/cost limits must apply; mock form now
  saves a draft and search filters rows (the product now generates a grounded create/search
  case); runtime budgets 30 s → 120 s (product default) in budget tests; new assertions
  (no `validation_bypass`, no `noop_button`) and 5 new tests for the fixed behaviours.
- `packages/testgen/test/autonomousWorkflow.test.ts` — auth expectations reflect that
  `AUTH-01` requires supplied credentials (only `AUTH-02` is generated without them).
- `packages/testgen/test/playwrightExporter.test.ts` — two `page.goto(...)` expectations now
  include `process.env.AUT_BASE_URL ??`.
- `packages/testgen/test/observationGroundedGenerator.test.ts` — appended a navigation case
  (self-link skipped).

## Tooling fixes discovered during the audit (evaluation harness only)

- API workspace is copied out of UTA's own git repository before `investigate` (otherwise git
  history discovery read UTA's repository); the contaminated trial is set aside in
  `.runs/defect-benchmark/trials-superseded/` with a note.
- `score.ts` separates before-fix and after-fix trial roots by label and ignores MCP trials
  for accuracy.
- `reportIntegrity.py` verifies session/API report consistency (see
  `REPORTING_ARTIFACT_INTEGRITY.md`).
