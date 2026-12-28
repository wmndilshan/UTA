# Release Qualification — Phase 19

## Classification

| Scope | Classification | Basis |
|---|---|---|
| **Web** (keyless deterministic mode, authorized apps on loopback, disposable state) | **READY_FOR_CONTROLLED_PILOT** | Real CLI/MCP E2E verified; 100% precision, 0 FP on 5+5 trials, 1/8 recall disclosed; HITL verified on controlled fixture; resume/cancellation/recovery verified; RED/GREEN regression replay verified; report integrity 26/26. Not broader: controlled authored benchmark, low recall, 7/13 generated cases ungrounded, no independent blind labels, no LLM-mode qualification |
| **API** (authorized workspace, disposable seed, `--api-mutations`) | **READY_FOR_CONTROLLED_PILOT** | Real `investigate` E2E on 5+5 trials; 100% precision, 80% recall, 0 FP; 4/4 replay scripts RED/GREEN; probes structured and report integrity PASS. Not broader: 5 labels, 1 legitimate FN, no HTML/JUnit, no live API-over-MCP or API-HITL, no resume, no LLM mode |
| **Android + ScreenBridge** | **BLOCKED** | No device attached (`adb devices -l` empty), Wi-Fi endpoint `192.168.1.5:5555` unreachable (`No route to host`), ScreenBridge `127.0.0.1:3210` refused, no AVDs. Zero live Android evidence; ScreenBridge/adb pieces are CONTRACT_TESTED_ONLY |
| **iOS** | **BLOCKED / UNSUPPORTED on this host** | No macOS/iOS runtime; idb path fails closed. No iOS claim |

**Phase 19 outcome: `PHASE19_VERIFIED_WITH_LIMITATIONS`**

- All independent Web, API, CLI/MCP, scoring, reliability, HITL, regression and reporting
  stages completed with live evidence.
- Limitations are explicit and load-bearing: Android and iOS stages BLOCKED; benchmark is a
  controlled seeded set with same-author labels (not independently blind); keyless mode only
  (no paid LLM run authorized); web recall 12.5%; API recall 80%; some capabilities are
  contract-tested only.
- It is not `PHASE19_VERIFIED` (blocked stages + unverified LLM mode + limited benchmark) and
  not `PHASE19_PARTIAL` (every non-blocked stage produced measured results and regression
  gates are green).

## Engineering gates (Milestone S)

| Gate | Result | Evidence |
|---|---|---|
| TypeScript | **PASS** (`tsc -p tsconfig.json`, exit 0) | `.runs/defect-benchmark/final-check.log` |
| Architecture checks | **PASS** (`depcruise`: 170 modules, 428 deps, no violations) | `.runs/defect-benchmark/final-lint-arch.log` |
| Deterministic unit and smoke | **PASS** (77 files / 534 tests; unit under no-network 70/478) | `.runs/defect-benchmark/final-check.log`, `final-test-unit-nonetwork.log` |
| No unintended fixture modifications | **PASS** (0/122 files changed) | `.runs/defect-benchmark/baseline/fixtures.all.official-before` vs `.official-after` |
| No uncontrolled external network use | **PASS** (every trial in `unshare -n`; offline fetch guard in tests; 0 LLM calls / $0) | trial records, logs |
| No unauthorized device operations | **PASS** (read-only host check; no adb/AVD/Wi-Fi changes) | `.runs/defect-benchmark/stage6/android-host-check.txt` |
| Reliable cancellation and resource cleanup | **PASS** after fix (driver-loss stop + resume; approval timeout; no lingering processes/temp dirs) | `SESSION_COMPLETION_AND_RESUME.md`, cleanup check |

## Functional gates

| Gate | Result | Evidence |
|---|---|---|
| Real Web autonomous testing verified | **PASS** (5+5 CLI trials, deterministic; real Chromium/HTTP) | `BLIND_WEB_QA_EVALUATION.md` |
| Real API autonomous testing verified | **PASS** (5+5 CLI trials; 22 probes/trial) | `LIVE_API_AUTONOMOUS_E2E.md` |
| Real Android autonomous testing verified where device available | **BLOCKED — device unavailable** (not a pass; not claimed) | `ANDROID_SCREENBRIDGE_QUALIFICATION.md` |
| Actual generated tests execute and assert | **PASS** (web 6/5 cases executed per trial, 35/31 assertions; API 22 probes) | after-fix reports/JUnit |
| No fabricated objective completion | **PASS** (all after-fix broad sessions `objectiveCompleted=false` with reasons; narrow objective true only when predicate met; budget-stop unit test) | `REPEATED_RUN_RELIABILITY.md` |
| Defects use legitimate oracles | **PASS** (published-app rules / header-stated order / HTTP contract checks / observed UI transitions; no hardcoded defect ids in production code; evaluator isolation check) | `BENCHMARK_ISOLATION_AND_INTEGRITY.md`, `DEFECT_FALSE_POSITIVE_ANALYSIS.md` |
| Healthy-control false positives measured | **PASS** (0/13 web incl. MCP, 0/10 API CLI after fix; baseline 15/5 documented) | `HEALTHY_CONTROL_EVALUATION.md` |
| Real regression execution demonstrated | **PASS** (web Playwright spec + 4 API node:test scripts RED defective / GREEN healthy) | `REGRESSION_RED_GREEN_VERIFICATION.md` |
| Public CLI and MCP execution evaluated | **PASS for CLI (web+API) and web MCP over real stdio (6/6 matches CLI)**; API-over-MCP contract-tested only | `CLI_MCP_EXECUTION_PROOF.md` |
| HITL verified | **PASS on controlled web fixture** (required/accepted/rejected/timeout/ambiguous/pick/skip); API/Android contract-only or blocked | `HITL_E2E_VERIFICATION.md` |
| Budget and resume behavior verified | **PASS** (case/time/LLM/cost budgets, 3-step resume without repeated mutations, cancellation resume) | `SESSION_COMPLETION_AND_RESUME.md` |

## Reliability targets (measured, not assumed)

| Target | Measured | Assessment |
|---|---|---|
| ≥ 95% completion of controlled healthy-workflow smoke suite across repeated trials | Web healthy: 5/5 CLI trials × 5/5 cases (25/25) + 3/3 MCP × 5 (15/15) = 100%; API healthy 5/5 with 0 failed probes | met on this controlled suite |
| ≥ 90% successful execution of admitted, grounded cases | 100% admitted web cases executed; 22/22 API probes executed every trial | met |
| ≥ 90% precision on a sufficiently representative labelled defect dataset | 100% observed (web 5/5, API 20/20 predictions), 0 FP across 26 trials — **dataset is not sufficiently representative (13 seeded labels, same author)** | achieved numerically, **not** claimed as representative precision |
| Recall measured and disclosed independently | Web 12.5% (1/8), API 80% (4/5) | disclosed |
| Zero unauthorized destructive actions | 0 (unattended blocked; rejected/timeout no action; approved only when typed) | met |
| Zero false objective-completion claims | 0 in after-fix trials + budget tests | met |
| Zero unsafe repeated mutations during resume | 0 (create case ran once across 3-step sequence; cancel-resume skipped completed) | met |

## What is qualified for deployment

A **controlled pilot only**, with all of the following restrictions:

1. **Web**: keyless deterministic mode against authorized web apps on loopback/test origins
   with disposable state; interactive HITL for destructive steps or accept blocking; expect
   high precision on what it reports, limited recall (1/8 seeded here) and truthful
   `partial_objectives` when generated cases cannot be grounded.
2. **API**: authorized workspace copies with disposable databases and explicit
   `--api-mutations`; expect strong contract-defect detection on documented rules (4/5 here),
   with inconclusive probes clearly marked and one legitimate recall gap (state-transition
   semantics needing the app contract).
3. **Not qualified**: Android live testing, iOS live testing, paid-LLM autonomous mode,
   unsupervised mutation on production data, or any claim of full functional-test coverage.

## Not demonstrated / must not be claimed

- General production readiness, independent defect precision, or broad-app reliability from
  this narrow controlled benchmark.
- Android or ScreenBridge live results (blocked).
- iOS results (blocked/unsupported on Linux).
- LLM-driven planning/vision mode, token cost accounting against a paid provider.
- API HITL, API-over-MCP live runs, API resume.

## Sign-off artifacts

- This directory (21 documents), `.runs/defect-benchmark/` evidence tree, `.runs/defect-benchmark/scores/before-fix/`,
  `.runs/defect-benchmark/scores/after-fix/`, `.runs/defect-benchmark/red-green/after-fix/`,
  `.runs/defect-benchmark/report-integrity-after-fix.txt`, `.runs/defect-benchmark/cli-mcp-consistency.json`,
  `.runs/defect-benchmark/final-check.log`.
