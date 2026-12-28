# Final Regression Results — Phase 19 (Stage 11)

All commands below ran on the final tree, after the official after-fix trials, with no
production source change since the trials' recorded digest
`2d0e6a40be4b526e51e48e098f82432d841df278967b70a7bf596da7ee8c9c22`.

## Gates and exact outcomes

| Gate | Command | Exit | Outcome | Record |
|---|---|---:|---|---|
| Typecheck + architecture + full deterministic suite | `pnpm check` | **0** | typecheck clean; `✔ no dependency violations found (170 modules, 428 dependencies cruised)`; **77 test files, 534 tests passed**, 123.0 s | `.runs/defect-benchmark/final-check.log` |
| Architecture lint alone | `pnpm lint:arch` | **0** | `✔ no dependency violations found (170 modules, 428 dependencies cruised)` | `.runs/defect-benchmark/final-lint-arch.log` |
| Deterministic unit suite with no external network | `unshare -n -r bash -c 'ip link set lo up && exec pnpm test:unit'` | **0** | **70 test files, 478 tests passed**, 71.5 s (unit excludes the browser smoke files; the API oracle tests are included; the full 77-file/534-test `pnpm check` above covers the web oracles and smoke) | `.runs/defect-benchmark/final-test-unit-nonetwork.log` |
| Baseline gates (Stage 1 reproduction) | `pnpm check`, `pnpm test:unit`, `pnpm test:smoke`, check with offline network guard | 0, 0, 0, 0 | 125.5 s / 69.8 s / 35.3 s / 118.8 s | `.runs/defect-benchmark/baseline/gates.summary`, `*.log` |
| No unintended fixture modifications | SHA-256 over all 122 fixture files (excluding nested `.git`) before vs after official runs | equivalent | 0 changed, 0 added, 0 missing | `.runs/defect-benchmark/baseline/fixtures.all.official-before` vs `.official-after` (and `.before` from Stage 1) |
| Git tree untouched by runs | `git status --porcelain` before vs after official runs | – | only added entry is this audit directory; nothing staged (`git diff --cached` empty); HEAD `6177e22`, branch `main` | `.runs/defect-benchmark/baseline/git-status.official-before` / `.official-after` |
| No uncontrolled external network | every trial in `unshare -n` (loopback only); `pnpm check` loads offline fetch guard; unit suite also passed inside `unshare -n` | 0 | no external fetch; 0 LLM calls; API provider keys stripped | logs above; all `trial.json` |
| No unauthorized device operations | Android host check only (read-only); no adb install/tcpip/wireless/pair; no AVD created | – | nothing changed | `.runs/defect-benchmark/stage6/android-host-check.txt` |
| Resource cleanup | no lingering Chromium/server/Playwright processes; no test-owned `/tmp/uta-*` dirs left; `/tmp/playwright-transform-cache-1000` pre-existed (left in place) | – | clean | checked after gates |
| Opt-in suites untouched | `.live.test.ts` and `.benchmark.test.ts` not collected by default; not run (no paid authorization; historical benchmark claims not reused) | – | – | `vitest.config.ts` |

Inside the 77-file check: `eval/defect-benchmark/harness/dataset.test.ts` (6 tests: freeze, isolation,
anchored edits, deterministic builds), `oracle.api.test.ts` (8: healthy satisfies rules,
only-X variants deviate only on their probe, defective deviates on unmasked probes),
`oracle.web.smoke.test.ts` (19: same for LendLog over HTTP + Chromium),
`packages/adapter-web/test/defectScorer.test.ts` (36), `groundTruthIsolation.test.ts` (4),
`packages/control-plane/test/autonomousSession.test.ts` (11), `schedulerAndDeduplication.test.ts`,
`graph.test.ts`, `apps/cli/test/human.test.ts` (4), `apps/mcp/test/workspace.test.ts` (2),
`packages/control-plane/test/apiProbes.test.ts` (11),
`autonomousDefectEvaluation.test.ts`, `packages/testgen/test/groundedOnObservedUi.test.ts`,
`packages/core/test/location.test.ts`, `columnSorted.test.ts`.

## Final evidence-producing commands (after the gate)

| Step | Command | Result |
|---|---|---|
| Official after-fix trials | `bash .runs/defect-benchmark/scratch/after-fix-batch.sh` (calls `eval/defect-benchmark/harness/run-batch.sh 5 web-lendlog-defective web-lendlog-healthy`, then API, then MCP loop) | 26 trials, all complete, exit 0 script |
| Scoring | `node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label after-fix` | exit 0; table below; scores in `.runs/defect-benchmark/scores/after-fix/` |
| Baseline re-score after root split | `node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label before-fix` | exit 0; identical metrics to original `.original.json` |
| Web RED/GREEN | `unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts web-lendlog-defective 1 --label after-fix'` | `REG-SORT-1.spec.ts`: RED defective / GREEN healthy |
| API RED/GREEN | same with `api-workshop-billing-defective 1` | 4/4 scripts RED defective / GREEN healthy |
| Report integrity | `python3 eval/defect-benchmark/harness/reportIntegrity.py <all after-fix reports>` | 26 PASS / 0 FAIL |
| CLI/MCP consistency | comparison over 6 paired trials | 6/6 identical outcome signatures |
| Diff | `diff` current production `src` vs `.runs/defect-benchmark/source-snapshots/before-fix.tar` (snapshot digest matches baseline trials `3a3daf5c…`) | 24 files changed (22 modified + 2 new), +1,307 / −238 lines |

## Final scores (frozen labels, dataset digest `1e2ba994…`)

| Case | Trials | Labeled | TP | FP | FN | Dup | Healthy | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| web-lendlog-defective | 5 | 40 | 5 | 0 | 35 | 0 | 0 | 100.0% | 12.5% | 22.2% |
| web-lendlog-healthy | 5 | 0 | 0 | 0 | 0 | 0 | 0 | n/a | n/a | n/a |
| api-workshop-billing-defective | 5 | 25 | 20 | 0 | 5 | 0 | 0 | 100.0% | 80.0% | 88.9% |
| api-workshop-billing-healthy | 5 | 0 | 0 | 0 | 0 | 0 | 0 | n/a | n/a | n/a |

Before-fix table (same dataset/labels, preserved at `.runs/defect-benchmark/scores/before-fix/`):
web-defective TP 0 / FP 15 / FN 40 (0% precision, 0% recall); web-healthy FP 15;
api-defective TP 10 / FP 10 / FN 15 (50%, 40%); api-healthy FP 5.

## Disclosed test changes (no deterministic regression was weakened)

- `packages/control-plane/test/autonomousSession.test.ts`: runner mock strips tiers; budget
  tests declare spend-capable tiers where cost/LLM limits apply; mock form saves drafts and
  search filters rows (product now generates grounded create/search cases); runtime budgets
  30 s → 120 s in budget tests; added assertions (no `validation_bypass`, no false `noop_button`)
  and 5 new tests for resume accumulation, driver_lost, time-budget stop reason.
- `packages/testgen/test/autonomousWorkflow.test.ts`: `AUTH-01` only with supplied credentials.
- `packages/testgen/test/playwrightExporter.test.ts`: `page.goto(process.env.AUT_BASE_URL ?? …)`.
- `packages/testgen/test/observationGroundedGenerator.test.ts`: appended self-link skip case.
- New tests: `packages/core/test/{location,columnSorted}.test.ts`,
  `packages/control-plane/test/{phase19.evalFindings,apiProbes.phase19}.test.ts`,
  `packages/testgen/test/groundedOnObservedUi.test.ts`, `apps/cli/test/human.test.ts`,
  `apps/mcp/test/workspace.test.ts`, `eval/defect-benchmark/harness/*.test.ts` (dataset/oracles).

No changes were made to `packages/adapter-web/test/defectScorer.ts`,
`groundTruthIsolation.test.ts`, `dismissOverlay.ts`, fixture files, the eval dataset,
`oracle` implementations, labels, or the live/benchmark opt-in suites.
