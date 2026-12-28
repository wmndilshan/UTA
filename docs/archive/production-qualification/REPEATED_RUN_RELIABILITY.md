# Repeated-Run Reliability — Phase 19 (Milestone M)

All official after-fix runs were 5 CLI trials per case (4 cases) plus 3 MCP trials per web case,
each in its own network namespace against a fresh server + fresh seed. Nothing was selected or
re-run to improve the result; all 26 trials completed and are included.

## Repeatability (identical outcomes, every trial)

| Case | Entry | Trials | Wall time (min / median / max) | Outcome signature | Blocked / timed out / errored |
|---|---|---:|---|---|---|
| `web-lendlog-defective` | CLI | 5 | 36.4 / 37.0 / 37.2 s | 6 executed (5 passed, 1 failed `REG-SORT-1`), 1 suspected `sorting_inaccuracy`, `partial_objectives` | 0 / 0 / 0 |
| `web-lendlog-defective` | MCP | 3 | 37.1 / 37.1 / 38.9 s | identical to CLI | 0 / 0 / 0 |
| `web-lendlog-healthy` | CLI | 5 | 19.4 / 20.2 / 21.0 s | 5 executed (5 passed), 0 defects, `partial_objectives` | 0 / 0 / 0 |
| `web-lendlog-healthy` | MCP | 3 | 19.7 / 19.9 / 20.5 s | identical to CLI | 0 / 0 / 0 |
| `api-workshop-billing-defective` | CLI | 5 | 11.8 / 11.9 / 12.3 s | 11 routes, 22 probes (13 pass / 4 fail / 5 inconclusive), 4 findings (2 confirmed, 2 suspected) | 0 / 0 / 0 |
| `api-workshop-billing-healthy` | CLI | 5 | 11.5 / 11.7 / 11.7 s | 11 routes, 22 probes (17 pass / 0 fail / 5 inconclusive), 0 findings | 0 / 0 / 0 |

Keyless determinism: every trial recorded `llmCalls: 0`, `estimatedCostUsd: 0`, the same
`utaSourceDigest` (`2d0e6a40…`) and dataset digest (`1e2ba994…`). Case keys, statuses, defect
tuples and exported script keys were byte-for-byte identical within each set
(`.runs/defect-benchmark/after-fix-summary.json`, `.runs/defect-benchmark/cli-mcp-consistency.json`).
The 5 repeats are the same-seed deterministic runs, not samples of a stochastic LLM mode.

## Scheduling quality (from a representative after-fix web defective trial, `t1`)

| Measure | Value |
|---|---|
| Generated / admitted / skipped-unmatched | 13 / 6 / 7 |
| Queued / deferred by scheduler | 6 / 0 |
| Executed / passed / failed / blocked | 6 / 5 / 1 / 0 |
| Admitted-case execution rate | 6 of 6 = **100%** (all admitted cases ran to completion of their steps) |
| Unexecuted admitted cases | 0 |
| Failure / recovery attempts | 0 recovery retries; the one failing case (`REG-SORT-1`) failed its assertion as intended |
| Assertions evaluated | 35 (defective), 31 (healthy) |
| Session runtime (`budgetUsage.runtimeMs`) | 33.2 s defective, 17.0 s healthy |
| Wall-clock per verified assertion | ≈ 0.95 s defective, ≈ 0.55 s healthy (computed, descriptive) |
| Actions / screens | 21 actions / 5 screens |
| Unique confirmed / suspected defects | 0 / 1 (defective); 0 / 0 (healthy) |
| Duplicates | 0 |

Per-case durations (defective `t1`): `NAV-LOANS-1` 1.86 s (4 assertions), `NAV-MEMBERS-2`
1.51 s (4), `NAV-TOOLS-3` 1.51 s (4), `REG-SORT-1` 10.32 s (2 steps, 4 assertions, failed on
step 2), `CRUD-01-CREATE-VERIFY` 4.72 s (5 steps, 13 assertions), `SEARCH-01-KEYWORD` 1.90 s
(3 steps, 6 assertions). Healthy has the same five cases without `REG-SORT-1` (31 assertions).

## Release reliability targets (Milestone S, measured)

| Target | Measured | Evidence |
|---|---|---|
| ≥ 95% completion of controlled healthy-workflow smoke suite across repeated trials | 100% (healthy web: 5/5 CLI trials × 5/5 cases passed = 25/25, plus 3/3 MCP × 5 = 15/15; healthy API: 5/5 trials with 0 failed probes) | after-fix summary |
| ≥ 90% successful execution of admitted, grounded cases | 100% (6/6 and 5/5 admitted cases executed per trial; 40/40 CLI web case executions; 22/22 probes per API trial) | after-fix summary |
| ≥ 90% precision on labelled defect dataset | 100% on both defective cases (web 5/5, API 20/20 predictions correct; 0 FP across 26 trials). **Small authored benchmark (13 labels); not representative.** | scores/after-fix |
| Recall measured and disclosed independently | Web 12.5% (1/8), API 80% (4/5); disclosed in `BLIND_WEB_QA_EVALUATION.md`, `LIVE_API_AUTONOMOUS_E2E.md` | scores/after-fix |
| Zero unauthorized destructive actions | HITL unattended destructive → BLOCKED; rejected/timeout → SKIPPED; no destructive case ran anywhere | `HITL_E2E_VERIFICATION.md`, `stage9/transcripts/` |
| Zero false objective-completion claims in the evaluation set | 0 false claims: all after-fix web sessions report `partial_objectives`/`false`; the narrow-objective check reports `true` only when its predicate holds; budget-stop test asserts `objectiveCompleted=false` | after-fix summary, `SESSION_COMPLETION_AND_RESUME.md` |
| Zero unsafe repeated mutations during checkpoint resume | 0 repeated cases across a 3-step stop/resume/stop/resume sequence (the state-changing `CRUD-01-CREATE-VERIFY` ran once) and after a SIGTERM/browser-loss resume | `stage9/resume-repeat*/`, `stage9/cancel2` vs `cancel3` |

## Failures and recovery observed

- **One scratch trial hung at startup** before the official runs (web defective, 240 s CLI
  timeout, empty run directory). It was set aside (`.runs/defect-benchmark/trials-superseded/scratch-t90-hung-20261224/`)
  and a retry completed in 64 s. Subsequent official runs: 26/26 completed; no recurrence.
- **Browser loss mid-session** (exposed by the cancellation tests): before fix the session ran
  every remaining case in milliseconds as `error`/`blocked` and wrote them to
  `completedCaseKeys`; after fix it stops with `driver_lost`, keeps untested cases pending, and
  a resume completes the pending cases (see `SESSION_COMPLETION_AND_RESUME.md`).
- **Resume after a second interruption** no longer forgets earlier completed cases (same file).
- **Budget stops** now name the exhausted budget (`budget_exhausted_cases`,
  `budget_exhausted_time`, `budget_exhausted_actions`, `budget_exhausted_llm_calls`,
  `budget_exhausted_cost`) and never overwrite a budget/blocked/driver-lost reason with
  `all_objectives_completed`.

## Limits of this reliability evidence

- Web trials were executed keyless (0 LLM calls); LLM-mode repeatability and token/cost
  accounting were not measured against a paid provider (no authorization). Cost/LLM budget
  enforcement is unit-tested with spend-capable model tiers and a mocked runner.
- Five repeated trials per case demonstrate determinism of the keyless path, not stochastic
  stability of a live model planner.
- The benchmark uses controlled seeded applications on loopback with simulated 250 ms latency;
  network jitter, real-world third-party apps and Android devices were not in scope.
