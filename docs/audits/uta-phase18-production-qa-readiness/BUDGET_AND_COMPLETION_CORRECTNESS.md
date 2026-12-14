# Budget and Completion Correctness (Phase 18)

## Budget

- Defaults unchanged: `maxRuntimeMs=120000`, `maxActions=50`, `maxTestCases=10` (CLI overrides).
- Scheduler reserves wrap-up time; does **not** inflate timeouts to hide failures.
- Stopping reasons: `budget_exhausted_time|actions|cases`, `all_objectives_completed`, `partial_objectives`, `blocked`.

## Completion predicates

- `evaluateObjectiveCompletion` requires all non-supporting, non-SKIPPED subgoals `COMPLETED`.
- Explore completes from multi-screen discovery when screens visited, or `SKIPPED` honestly when budget-protected.
- `objectiveCompleted=true` is not granted merely because the process exited.

## Measured

| Platform | objectiveCompleted | stoppingReason |
|---|---|---|
| Web fixture | true | all_objectives_completed |
| Android ScreenBridge | true | all_objectives_completed |
