# Session Completion and Resume — Phase 19 (Milestones K + L resume)

All live evidence is under `.runs/defect-benchmark/stage9/`; unit tests are in
`packages/control-plane/test/autonomousSession.test.ts` (11 tests), `schedulerAndDeduplication.test.ts`
and `graph.test.ts`. Live runs were keyless (`UTA_ENV_FILE` empty), against built LendLog
healthy/defective variants started on loopback.

## Live scenarios and observed results

| Scenario | Command / setup | Result | Evidence |
|---|---|---|---|
| Normal completion (narrow objective) | `autonomous-test -p web --url <healthy> --objective "Find bugs and report defects"` | `stoppingReason: all_objectives_completed`, `objectiveCompleted: true`, subgoals `[detect-defects COMPLETED]`, 4 cases executed, 0 defects, exit 0 | `stage9/budget-small/small-objective.json` |
| Broad objective with ungrounded cases | default objective, `--max-cases 3` | `stoppingReason: partial_objectives`, `objectiveCompleted: false`; `execute-workflows: PARTIAL — 3 executed, 7 could not be grounded on the live UI` (honest: generated cases that cannot resolve on the UI are not claimed as tested) | `stage9/budget-small/zero-llm-budget.json` |
| Maximum case budget | `--max-cases 1` | `stoppingReason: budget_exhausted_cases`, `objectiveCompleted: false`, `resumeAvailable: true`; schedule queued 1 / deferred 2 (`Beyond maxTestCases=1`); checkpoint completed `[NAV-LOANS-1]`, pending `[SEARCH-01-KEYWORD]` | `stage9/budget/run1.json` |
| Resume after case-cap stop | `--resume-from <checkpoint>` with cap 10 | `NAV-LOANS-1` not repeated; ran `NAV-MEMBERS-2`, `NAV-TOOLS-3`, `CRUD-01-CREATE-VERIFY`, `SEARCH-01-KEYWORD`; 0 defects; `llmCalls: 0`; checkpoint completed all 5 | `stage9/budget/run2.json` |
| LLM-call / cost budgets in keyless mode | `--max-llm-calls 0 --max-cost 0 --max-cases 3` | ran 3 cases normally; `llmCalls: 0`, `estimatedCostUsd: 0`; **not** stopped by cost/LLM budget (nothing could be spent) | `stage9/budget-small/zero-llm-budget.json`; unit tests `runs cases without a model however small the LLM budgets are`, `stops before the next case once the cost budget is reached`, `names the LLM call budget, not the case cap…` |
| Tiny time budget | `--max-time 1500` | **before fix**: `partial_objectives` although 0 cases ran and the scheduler deferred all 5 with `Insufficient remaining time (need ~6000ms, spendable 0ms after reserve)`; **after fix**: `budget_exhausted_time`, `objectiveCompleted: false`, `resumeAvailable: true` | before: `stage9/budget-small/tiny-time.json`; after: `stage9/budget-small/tiny-time-after.json`; unit test `names the time budget when the scheduler defers every admitted case for lack of time` |
| Three-step stop → resume → stop → resume | `--max-cases 2`, then `--resume-from --max-cases 1`, then `--resume-from --max-cases 10` | **before fix**: step 1 ran `NAV-LOANS-1` + `CRUD-01-CREATE-VERIFY`; step 2 checkpoint forgot them (completed only `[SEARCH-01-KEYWORD]`); step 3 **re-ran** both, including the state-changing `CRUD-01-CREATE-VERIFY`. **after fix**: checkpoint accumulates (`[NAV-LOANS-1, CRUD-01-CREATE-VERIFY, SEARCH-01-KEYWORD]` after step 2); step 3 ran only `NAV-MEMBERS-2`, `NAV-TOOLS-3`; `CRUD-01-CREATE-VERIFY` executed exactly once across all three sessions | before: `stage9/resume-repeat/`; after: `stage9/resume-repeat-fixed/`; unit test `does not forget cases completed before an interruption when a resumed run is interrupted again` |
| Cancellation / browser loss mid-session | live session against the defective variant (300 ms latency); after the first completed case the browser was closed by sending SIGTERM to the session process | **before fix** (`cancel2/`): the session kept going; the remaining 5 cases each returned `error`/`blocked` in ~10–100 ms with `WebDriver not started (or every tab was closed)` / `page.goto: Target page, context or browser has been closed`, were written into `completedCaseKeys`, and the report ended as a normal `partial_objectives` run. **after fix** (`cancel3/run1.json`): `stoppingReason: driver_lost`, `objectiveCompleted: false`, `resumeAvailable: true`; only 2 reports (`NAV-LOANS-1` passed, `NAV-MEMBERS-2` error); checkpoint completed `[NAV-LOANS-1]`, pending 5. **Resume** (`cancel3/run2.json`): `NAV-LOANS-1` skipped; ran `NAV-MEMBERS-2`, `NAV-TOOLS-3`, `REG-SORT-1` (**failed on the live defective table** → 1 suspected `sorting_inaccuracy` defect), `CRUD-01-CREATE-VERIFY`, `SEARCH-01-KEYWORD`; final checkpoint lists all 6 | `stage9/cancel2/` (before), `stage9/cancel3/` (after); unit test `stops with driver_lost and keeps untested cases pending when the browser closes mid-session` |

Note on the cancellation attempt itself: the first SIGINT attempt (`stage9/sigint/`) was sent
from a non-interactive background shell, where bash sets SIGINT to ignored for background jobs,
so the session finished; that run is kept but is **not** counted as a cancellation test.

## Fixes made from these findings

1. **Completed cases are never forgotten across resumes** (`autonomousSession.ts`):
   `priorCompletedKeys` from the accepted checkpoint are unioned with this run's executed cases
   in every checkpoint write (intermediate and final). `priorCaseProgress` entries are carried
   over. Checkpoints now also record outstanding admitted cases (`pendingCaseKeys` /
   `pendingCases`), including scheduler-deferred ones (previously always empty at the end), so
   pending work is visible.
2. **A dead driver stops the session** (`autonomousSession.ts`): a case whose report is
   `error` or whose summary says the launch failed / browser closed did not test the
   application. It is excluded from `completedCaseKeys` (stays pending for resume) and the
   driver is probed (bounded 10 s); if the probe fails, the session stops with the new
   `stoppingReason: "driver_lost"`, keeps remaining cases pending and reports
   `resumeAvailable: true`. `execute-workflows` / `detect-defects` count only cases that
   actually tested the app.
3. **Accurate stop reason for an exhausted scheduler**: when the scheduler cannot fit any
   admitted case, the session reports `budget_exhausted_time` or `budget_exhausted_actions`
   according to the deferral reason instead of `partial_objectives`.
4. **No false completion claim in mid-run checkpoints**: `writeCheckpoint` no longer writes the
   placeholder `all_objectives_completed` before the session has ended; a checkpoint preserved
   by a kill carries no stopping reason (or a budget reason if that is why it stopped).

## Scheduling-quality measures (from the frozen after-fix trials)

See `REPEATED_RUN_RELIABILITY.md` for the per-trial table: admitted vs executed, passed/failed,
deferred/unexecuted cases, defect counts, wall time and per-case durations; assertions
evaluated and recovery attempts are recorded in each `autonomous-report.json` and JUnit.

## What is not claimed

- A case in flight when the process is killed is re-run on resume (it was never marked
  complete). Its partial side effects are not rolled back; this risks a repeated partial
  mutation if the case had already mutated the app before interruption. The checkpoint records
  only whole completed cases, not intra-case progress.
- Time/cost/LLM budgets were exercised with keyless runs and spend-capable unit tests; no paid
  LLM run was made (no authorization), so real-token cost accounting is unit-verified only.
- Android resume/HITL/cancellation is not verified live (no device; see
  `ANDROID_SCREENBRIDGE_QUALIFICATION.md`).
