# Codex Context Handoff — Phase 19

## Where things stand

Phase 19 (Independent Production Qualification) is complete for everything that does not
require a physical Android device, macOS/iOS runtime, or a paid LLM key. Nothing is committed
or staged; the working tree holds the pre-existing uncommitted work from earlier requests plus
the Phase 19 changes below. Branch `main`, HEAD `6177e22`. Do **not** reset or clean.

- Phase outcome: **`PHASE19_VERIFIED_WITH_LIMITATIONS`**
- Release classification: **Web: READY_FOR_CONTROLLED_PILOT**; **API: READY_FOR_CONTROLLED_PILOT**;
  **Android: BLOCKED**; **iOS: BLOCKED** (no macOS/iOS runtime).
- Audit docs: `docs/archive/production-qualification/` (all 21 required files).

## What was changed in production code (uncommitted)

Source digest before Phase 19 fixes: `3a3daf5c…` (snapshot `.runs/defect-benchmark/source-snapshots/before-fix.tar`);
final: `2d0e6a40be4b526e51e48e098f82432d841df278967b70a7bf596da7ee8c9c22`.
24 production `src` files (22 modified + 2 new; +1,307 / −238 lines) — full table in
`BASELINE_AND_EXECUTION_AUDIT.md`. Main areas:

1. Grounded web test generation + oracles: goals regex (`goals.ts`), workflow generator on
   observed forms (`workflowGenerator.ts`), count fields are whole numbers (`testDataGenerator.ts`),
   nav grounding (`observationGroundedGenerator.ts`), self-link/no-op/sort oracles
   (`core/src/ui.ts`, `core/src/assertion.ts` `columnSorted`, `businessOracles.ts`,
   `defectDiscovery.ts`), Playwright export (`playwrightExporter.ts` — visible-text header
   locator, direction, `AUT_BASE_URL`), session orchestration (`autonomousSession.ts`,
   `coverageIntelligence.ts`) including honest completion/coverage, oracle regression cases,
   budget accuracy, resume accumulation (`priorCompletedKeys`), `driver_lost` stop, pending
   fields, no false mid-run stop reason.
2. API probing: `packages/tools/src/api/apiTesting.ts`, `crossLayer.ts`,
   `investigationEngine.ts`/`types.ts`, `playwrightApiRegression.ts` — templated id probes,
   action-route record-state probes, create-read persistence probe, numeric-boundary probe,
   replayable probe records and standalone `node:test` replay scripts; findings carry
   `method/path/businessRule/detail/probe`; report gains `apiTesting.probes[]`.
3. MCP: workspace is opt-in (`UTA_WORKSPACE_ROOT`) via `apps/mcp/src/workspace.ts` + `main.ts`.
4. HITL: `--approval-timeout <ms>` on `run` and `autonomous-test`, `TerminalHuman` per-request
   deadline returning safe defaults (`apps/cli/src/human.ts`, `packages/control-plane/src/humanTimeout.ts`,
   shared `safeDefaultAnswer` in `runner.ts`).

Tests added: `apps/cli/test/human.test.ts`, `apps/mcp/test/workspace.test.ts`,
`packages/core/test/{location,columnSorted}.test.ts`,
`packages/control-plane/test/{phase19.evalFindings,apiProbes.phase19}.test.ts`,
`packages/testgen/test/groundedOnObservedUi.test.ts`, `eval/defect-benchmark/harness/*.test.ts`.
Existing tests changed (disclosed, not weakened): `autonomousSession.test.ts`,
`autonomousWorkflow.test.ts`, `playwrightExporter.test.ts`, `observationGroundedGenerator.test.ts`
— details in `BASELINE_AND_EXECUTION_AUDIT.md` and `FINAL_REGRESSION_RESULTS.md`.

## Evaluation assets added (untracked, under `eval/defect-benchmark/`)

- `dataset.json` (frozen dataset, digest `1e2ba994…`, 24 files + 17 variant digests; two
  pre-run refreezes recorded).
- `apps/web-lendlog/`, `apps/api-workshop-billing/` — the two new AUTs (healthy + injection
  manifests with 8 web + 5 API defects).
- `evaluator/{labels,injection,oracle,spec}/` — evaluator-only ground truth and differential
  oracles.
- `harness/`: `run-trial.ts` (one trial, `--entry cli|mcp`, keyless env, netns used externally),
  `run-batch.sh`, `mcpClient.ts` (official MCP SDK over stdio), `red-green.ts` (independent
  regression replay + classify), `score.ts` (label-aware trial roots; only `--cli` trials),
  `dataset.ts`/`variants.ts`/`isolation.ts`/`servers.ts`, `reportIntegrity.py`, and tests
  (`dataset.test.ts`, `oracle.api.test.ts`, `oracle.web.smoke.test.ts`).

## Evidence map (ignored `.runs/defect-benchmark/`)

| Path | Content |
|---|---|
| `trials-before-fix/` | frozen pre-fix baseline: 4 cases × CLI t1–t5 (source `3a3daf5c…`) |
| `trials/` | official after-fix: 4 cases × CLI t1–t5 + web CLI/MCP t1–t3 (source `2d0e6a40…`) |
| `trials-superseded/` | contaminated API trial, hung scratch trial, scratch runs (each explained) |
| `scores/before-fix/`, `scores/after-fix/` | scorer outputs (`scores.md/json`); `.original.*` preserved |
| `red-green/after-fix/` | official web spec + 4 API replay scripts and outputs (`red-green.json/md`) |
| `red-green-after-fix-{web,api}.log` | console records of the RED/GREEN runs |
| `report-integrity-after-fix.txt` | 26/26 PASS over all after-fix trial reports |
| `cli-mcp-consistency.json` | 6/6 CLI vs MCP outcome signatures match |
| `after-fix-summary.{json,txt}` | per-trial aggregates |
| `stage9/` | live HITL transcripts, budget/resume/cancellation/session evidence, servers logs |
| `stage6/android-host-check.txt` | Android host availability evidence (BLOCKED) |
| `source-snapshots/` | `before-fix.tar` (verified matches baseline digest), `current-diff/` extract |
| `baseline/` | Stage 1 gate logs, fixture/git snapshots, summaries |
| `final-check.log`, `final-lint-arch.log`, `final-test-unit-nonetwork.log` | final Stage 11 gates |
| `scratch/` | helper scripts used to run/verify (after-fix batch, summarize, integrity, server) |

## Final measured results (for quick reference)

- Gates: `pnpm check` exit 0 (77 files / 534 tests; typecheck + 170-module arch clean);
  `pnpm test:unit` inside `unshare -n`: exit 0 (70 / 478).
- Scores (after / before):
  - web-defective: TP 5 / 0, FP 0 / 15, FN 35 / 40, precision 100% / 0%, recall 12.5% / 0%
  - web-healthy: FP 0 / 15
  - api-defective: TP 20 / 10, FP 0 / 10, FN 5 / 15, precision 100% / 50%, recall 80% / 40%
  - api-healthy: FP 0 / 5
- RED/GREEN: web `REG-SORT-1.spec.ts` RED defective / GREEN healthy; API 4/4 scripts RED
  defective / GREEN healthy (Android blocked).
- Trials: 26/26 complete, 0 blocked/timed-out; 0 LLM calls; fixtures unchanged (122 files);
  git status only adds this docs directory.

## How to reproduce

```bash
# deterministic gates
pnpm check
pnpm lint:arch
unshare -n -r bash -c 'ip link set lo up && exec pnpm test:unit'

# official trials (fresh dirs needed: move .runs/defect-benchmark/trials aside first)
bash eval/defect-benchmark/harness/run-batch.sh 5 web-lendlog-defective web-lendlog-healthy
bash eval/defect-benchmark/harness/run-batch.sh 5 api-workshop-billing-defective api-workshop-billing-healthy
for c in web-lendlog-defective web-lendlog-healthy; do for t in 1 2 3; do
  unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts "$1" "$2" mcp' _ "$c" "$t"
done; done

# scoring / regression / integrity
node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label after-fix
node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label before-fix
unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts web-lendlog-defective 1 --label after-fix'
unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts api-workshop-billing-defective 1 --label after-fix'
python3 eval/defect-benchmark/harness/reportIntegrity.py .runs/defect-benchmark/trials/*/autonomous-report.json  # API reports need api= prefix
```

(Scoring reads `--label before-fix` → `trials-before-fix/`, `--label after-fix` → `trials/`.)

## Do not

- Do not reset/clean the working tree; do not commit or stage without explicit user permission.
- Do not read or modify `.env`; keep all runs keyless (`UTA_ENV_FILE` empty) unless explicitly
  authorized to spend money on LLM calls.
- Do not change the frozen dataset, labels, oracles or applications — `verifyDataset()` will
  fail, and changing labels to fit results is forbidden.
- Do not reuse historical Phase 7/8/9 benchmark precision claims; the shared scorer
  `packages/adapter-web/test/defectScorer.ts` and `groundTruthIsolation.test.ts` must be preserved.
- Do not delete user-owned `/tmp` dirs (there are many). My scripted runs left no `/tmp/uta-*`
  directories; `/tmp/playwright-transform-cache-1000` pre-existed and was left in place.
- Do not enable wireless ADB or ScreenBridge on untrusted networks; the device was never
  reachable and nothing on the phone/SDK was changed.

## Next steps if work continues

1. Android/ScreenBridge qualification once the device is attached (`adb devices -l` shows
   `129305554R004031`) or Wi-Fi ADB `192.168.1.5:5555` is reachable with authorization and
   ScreenBridge is running at `:3210`; run the prepared `autonomous-test -p android` commands.
2. Improve web functional coverage/recall (ground the 7 skipped generator cases; add
   oracles for late-fee arithmetic, overdue filter, export download, edit persistence, duplicate
   email, active-loan count); API ship-state rule via contract expectation.
3. Optional paid live qualification (requires explicit user authorization) for LLM planner,
   token/cost accounting and vision grounding; never run `test:live` / `check:all` without it.
4. Reporting polish: session `environment` block, dedicated `warnings[]`, API HTML/JUnit.
5. Larger, independently authored benchmark before any release classification above
   `READY_FOR_CONTROLLED_PILOT`.
