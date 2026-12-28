# Local qualification, 25 December 2026

The starting checkout for this qualification was commit `9f4905a`. It included 13 modified files and 80 new files for the API integration. The first offline run passed 658 of 660 tests. Two fixture investigations failed because the shell lacked npm. With npm on PATH the complete five-test investigation suite passed. The initial architecture scan covered 231 modules and 601 dependencies.

## Reproduction

Use a disposable copy of the repository for evaluation, with Node 22, npm, pnpm 10.28.2 and Playwright Chromium. These commands use existing controlled inputs and write runtime evidence under the disposable checkout.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint:arch
pnpm test:unit
pnpm test:smoke
pnpm check
git diff --check

for app in api-workshop-billing web-lendlog; do
  for variant in defective healthy; do
    node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts "$app-$variant" 1
  done
  node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts "$app-defective" 1 --label qualification
done
node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label qualification
```

Run the following commands from the repository root against disposable loopback servers started with the SDK fixture helpers `startDefectiveApi()` and `startHealthyApi()`. The variables BAD and GOOD are their respective URLs. RUN is the ID returned by the defective run. A nonzero exit is expected for confirmed defects, RED replay and incomplete sessions.

```sh
SPEC=packages/api-testing-agent/fixtures/defective-api/openapi.yaml
pnpm uta api inspect --spec "$SPEC" --json
pnpm uta api run --spec "$SPEC" --url "$BAD" --allow-mutations --max-requests 500 --max-test-cases 300 --json
pnpm uta api report --run-id "$RUN" --json
pnpm uta api replay --run-id "$RUN" --url "$BAD" --allow-mutations --json
pnpm uta api replay --run-id "$RUN" --url "$GOOD" --allow-mutations --json
pnpm uta api run --spec "$SPEC" --url "$GOOD" --allow-mutations --max-requests 500 --max-test-cases 300 --json
pnpm uta autonomous-test -p api --url "$BAD" --spec "$SPEC" --api-mutations --max-actions 500 --max-cases 300 --objective "Verify API contracts, CRUD and validation" --json
```

The verification process used the equivalent direct CLI command `node --liftoff-only --import tsx apps/cli/src/main.ts`, with isolated run and state directories and an empty environment file.

## Offline gates

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed in a disposable checkout |
| `pnpm check` | TypeScript passed, architecture passed across 220 modules and 596 dependencies, and 666 tests passed in 90 files |
| `pnpm test:unit` | 610 passed in 83 files |
| `pnpm test:smoke` | 56 passed in seven files |
| Focused holdout and isolation checks following the final helper rename | Nine passed in two files |

All 162 tracked files under `fixtures/` and `eval/` matched their pre-test SHA-256 digests. The historical audits under `docs/archive/` are retained as historical records.

## Frozen dataset trial

One CLI trial per variant ran in a disposable checkout. The frozen evaluator scored one of eight LendLog defects and four of five Workshop Billing defects, with zero false positives. Both healthy variants produced zero defect predictions. The billing trials covered 22 probes each, with five inconclusive on each target. The web sorting regression and all four billing regressions went RED on their defective target and GREEN on their healthy target using unchanged scripts. These single trials measure the named fixtures only.

The run is recorded in `.runs/qualification-local/final/`. Contract CLI and MCP results are under `.runs/qualification-local/contracts/`. Interrupted and resumed session records are under `.runs/qualification-local/interrupted/`.

## Contract and interface evidence

Both direct API runs covered 12 operations. The defective target yielded 14 confirmed findings from 170 requests, with 119 passed cases, 22 failed and two skipped. The healthy target yielded no findings from 139 requests, with 140 passed, zero failed and two skipped. Workflow checks can evaluate several requests together. The stored JSON counters, JUnit case and failure counts, and every file digest listed by four contract manifests were checked against the artifacts.

Thirteen executable regressions failed on the defective API and passed on the healthy API. One multi-request regression required a full workflow rerun and was skipped on both targets. An empty replay returned INCOMPLETE. Earlier output incorrectly counted that multi-request case as a healthy pass.

The autonomous CLI and a real MCP SDK client over stdio agreed on the API verdict FAILED, 14 confirmed findings, 170 requests and full operation coverage. The MCP target used the same specification, objective and budgets, with `includeApiMutations` explicitly enabled. No UI driver was required.

For a separate loopback LendLog session, the CLI and MCP ran the objective “Verify sorting and search” with 30 actions and five cases allowed. Both discovered five screens, executed three cases and reported partial completion. A real CLI interruption followed the completed create-and-verify case. Resuming from the saved checkpoint ran only the pending search and preserved the completed navigation and creation keys.

## Scope and limits

The frozen dataset is a controlled, same-author evaluation. Its billing application exercises the source-route investigation path. The separate SDK fixtures exercise the contract engine. The paid suite and older optional ground-truth suites were not run. The latter lack `fixtures/ground_truth_defects.json` and `fixtures/holdout_ground_truth_defects.json`.

Android and ScreenBridge have deterministic contract coverage. No device appeared in `adb devices`. Live iOS execution requires macOS and idb. Autonomous UI coverage is partial. Missing authentication and incomplete pagination checks can leave a contract session incomplete. Numeric regression synthesis only binds supported direct literal assertions with a matching local import. Other unbound templates explicitly skip.

Four alternating, warmed CLI inspections per revision took a median 2.32 seconds at `d015470` and 2.36 seconds after restructuring. Shared test load and the small sample preclude a speedup or slowdown claim. There is no comparable peak-memory measurement.
