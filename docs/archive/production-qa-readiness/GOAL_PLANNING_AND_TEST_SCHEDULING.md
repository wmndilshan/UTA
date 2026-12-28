# Goal Planning and Test Scheduling (Phase 18)

## Planning

- `parseObjective` derives goal kinds + measurable subgoals.
- Generators produce candidates; `admitGeneratedCases` enforces evidence gates (no invented auth, no CRUD without forms, assertions required).
- Observation-grounded cases preferred via tags `grounded` / `observation`.

## Scheduler (`testScheduler.ts`)

1. Score by objective relevance (arithmetic/grounded ≫ speculative auth).
2. Estimate duration/actions from step count + tags + restart cost.
3. Reserve wrap-up time (`reserveFraction` / `reserveMs`).
4. Queue only what fits remaining spendable budget.
5. Defer remainder with explicit skip reasons.
6. Live gate `canStartNextCase` before each case.

## Evidence

| Run | Queue | Deferred | Reserve | Outcome |
|---|---|---|---|---|
| Web fixture | 4 | 0 | ~14s | `objectiveCompleted=true`, 4 executed |
| Android ScreenBridge (adb actions) | 5 | 0 | ~17s | 5/5 passed, 8 screens |
| Unit | see `schedulerAndDeduplication.test.ts` | | | 5/5 PASS |
