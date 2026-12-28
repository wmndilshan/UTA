# Reporting and Artifact Integrity — Phase 19 (Milestone O)

## Artifacts produced by the product (verified on real runs)

| Produced by | Files | Verified on |
|---|---|---|
| `uta run <case>` (single case) | `<run>/report.html`, `report.json`, `junit.xml` (+ screenshots) | 9 HITL runs in `.runs/defect-benchmark/stage9/runs/` |
| `uta autonomous-test` (session) | per case: `reports/cases/<key>/{report.html,report.json,junit.xml}`; session: `reports/index.html`, `reports/junit.xml`; `phase11/session-report.json`, `phase11/autonomous-checkpoint.json`; CLI: `autonomous-report.json` | **26 official after-fix trials** (16 web CLI/MCP + 10 API) + Stage 9 sessions |
| `uta investigate` (API) | `investigation-report.json`, per-issue `investigation-<id>.json`, `api_regression_*.test.js` | 10 official after-fix API trials |

## Checker and its checks

`eval/defect-benchmark/harness/reportIntegrity.py` reads preserved reports and asserts, per session:

- identity/objective/target/platform present (`sessionId`, `goal`, `platform`, `appId`,
  `startedAt`, `endedAt`); `runReports.length == executedCases.length`; every step has
  assertion detail (`assertion`, `status`, `detail`, `by`);
- JUnit parses as XML with `tests == runReports`, `failures == count(failed|error)`,
  `skipped == count(other)`, one `<testcase>` per case, `<failure>` on failed/error and
  `<skipped>` on blocked/incomplete; names carry case key and title with `&quot;` escaping;
- every per-case `report.json` matches the session report's case key, status, step count;
  per-case `report.html` contains its case key/title; `index.html` links every case page and
  its counts (cases / passed / failed / other) equal the reports;
- `session-report.json` beside the checkpoint has the same stopping reason, summary and subgoals;
- checkpoint exists and carries identity/completed/pending keys;
- `exportedPlaywrightTests` only for executed cases, each script has `page.goto` + `test.describe`;
- defects have a known confidence status (`confirmed`/`suspected`/`inconclusive`) and a numeric
  confidence; `uniqueDefects` count equals `defectDedup.uniqueCount`;
  `totalObservations >= uniqueCount`; no `confirmed` is upgraded from `suspected` by scoring;
- `budgetUsage.runtimeMs > 0` (measured, not invented); cost is 0 only when `llmCalls` is 0;
- `objectiveCompleted` agrees with `stoppingReason` (`true` ↔ `all_objectives_completed`);
- API reports: identity/objective/status/summary/environment present, every finding carries
  `method`, `path`, `businessRule`, `detail` and replayable probe requests; probes carry
  `status` and `title`; every regression artifact path exists.

## Results

- **After-fix official trials: 26 / 26 PASS, 0 FAIL**
  (`.runs/defect-benchmark/report-integrity-after-fix.txt`, exit 0).
- Stage 9 live sessions/resumes: 6 / 6 PASS; HITL single-run `run` reports: 9 / 9 shape/status/
  approval checks PASS (blocked/passed/incomplete mapped correctly, human approval records present).
- Before-fix reports were not checked with this script (they predate several fields); the defect
  truth for them is in `scores/before-fix`.

## Report-data completeness against Milestone O

| Required data | Where | Status |
|---|---|---|
| Session identity | `sessionId` (UUID), `startedAt`, `endedAt`, `durationMs` | present |
| Objective | `goal` (raw text), `goalKinds` | present |
| Target | `appId` (web: base URL; API: workspace id), `platform`; trial record adds exact `baseUrl`, `command`, digests | present |
| Platform | `platform` | present |
| Environment | API investigation: `environment { workspaceRoot, node }`; session report: **not embedded** — recorded in `trial.json` (`command`, `utaSourceDigest`, `datasetDigest`, `variant.digest`) and `autonomous-report.json`'s run directory metadata | partial, disclosed |
| Test cases | `generatedCases`, `executedCases`, `runReports[].steps[]` | present |
| Passed/failed/incomplete/blocked | `runReports[].status`, JUnit, per-case reports, `generatorStats` | present |
| Assertion details | `steps[].assertions[]` `{assertion, status, detail, by}` | present |
| Unique defects / total observations | `uniqueDefects[]`, `defectDedup.{uniqueCount,totalObservations,duplicateRate}` | present |
| Confidence classes | `defects[].status` (`suspected`/`confirmed`) + `confidence`; `uniqueDefects[].confidenceClass` | present; suspected never reported as confirmed (web sort stays `suspected`, 0.6) |
| Reproduction status | `investigations[]` (`category`, `confidence`, `reproductionAttempts`, `successfulReproductions`, `reproductionSteps`, `regressionCase`) | present |
| Regression artifacts | `exportedPlaywrightTests[]` (web); `artifacts[]` + `apiTesting.findings[].probe` (API) | present |
| Budget consumption | `budgetUsage { actions, screens, testCases, runtimeMs, llmCalls, estimatedCostUsd }` | present; measured (runtimeMs > 0; cost 0 because 0 calls) |
| Completion status | `objectiveCompleted`, `stoppingReason`, `subgoals[].{status,progress,blockerReason}` | present |
| Warnings and limitations | `subgoals[].blockerReason` (ungrounded cases, not run), `generatorStats.skippedReasons`, `schedule.deferredReasons`, `stoppingReason` | present but **no dedicated `warnings[]` field** — gap |

## JUnit mapping (verified)

| Case status | JUnit mapping | Verified |
|---|---|---|
| `passed` | `<testcase>` with no child | yes (healthy web 5 cases, HITL approved) |
| `failed` | `<failure message="summary">` + failing step/assertion detail | yes (`REG-SORT-1`, HITL none) |
| `error` | `<failure>` (treated like failed) | yes (`driver_lost` error case in `stage9/cancel3`) |
| `blocked` / `incomplete` / `skipped` | `<skipped message="BLOCKED: summary">` | yes (HITL blocked/rejected/timeout runs; session counts) |

Escaping verified with titles containing quotes and the `↑` character (`&quot;Name ↑&quot;` in
JUnit, UTF-8 in HTML).

## Gaps and anomalies found

1. **Session report does not embed an `environment` block** (node/OS/workspace/URL only recorded
   in the API investigation report and in the surrounding trial record/command). Not invented;
   stored where measured.
2. **No dedicated warnings/limitations array** in the session report; limitation signals are
   present as subgoal `blockerReason`, skipped-generation reasons and schedule deferrals.
3. **API investigation has no HTML/JUnit output** — JSON report, per-issue JSON and replay
   scripts only; CI users would need to derive JUnit themselves.
4. A resumed session's `exportedPlaywrightTests` covers only cases executed in *that* resumed
   session; scripts for cases completed in the earlier session remain in the earlier
   `autonomous-report.json` (the checkpoint does not carry scripts forward). Internal totals of
   the resumed report agree with its own `runReports`.
5. The API `summary` field's `top=unparsed_suite_failure (inconclusive)` line is a heuristic
   roll-up of unrelated workspace test output, not a defect; the actual defect findings are in
   `apiTesting.findings[]` with explicit confidence. Report readers should use `findings`.

## Evidence

- Checker: `eval/defect-benchmark/harness/reportIntegrity.py`
- Official after-fix results: `.runs/defect-benchmark/report-integrity-after-fix.txt` (26 PASS / 0 FAIL)
- Stage 9 results: run manually over `stage9/**` reports (6 session PASS, 9 single-run checks OK)
- An example of real session artifacts: any
  `.runs/defect-benchmark/trials/web-lendlog-defective--t1--cli/runs/*/phase11/reports/`
