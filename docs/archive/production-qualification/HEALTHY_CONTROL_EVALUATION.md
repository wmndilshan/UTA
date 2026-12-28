# Healthy Control Evaluation — Phase 19 (Milestone J)

## Controls used

A healthy control is the same application source, same seed, same server, same inputs, with
**no defect injected**. It measures whether the agent reports defects that are not there. A
test failure is not automatically an AUT defect.

- `web-lendlog-healthy` (5 CLI trials + 3 MCP trials after fix; 5 CLI baseline trials)
- `api-workshop-billing-healthy` (5 CLI trials after fix; 5 CLI baseline trials)

All evidence is preserved under `.runs/defect-benchmark/trials/` (after) and
`.runs/defect-benchmark/trials-before-fix/` (before), summary `.runs/defect-benchmark/after-fix-summary.json`.

## Measured results

| Control / set | Trials | Findings | False alarms | Cases passed / failed | Assertions | LLM calls | Verdict |
|---|---:|---:|---:|---|---:|---:|---|
| Web healthy — before fix | 5 | 3 every trial | **15** | 3 passed / 1 failed per trial | 14 | 0 | 3 false alarms per trial |
| Web healthy — after fix (CLI) | 5 | **0** | **0** | 5 passed / 0 failed every trial | 31 | 0 | clean |
| Web healthy — after fix (MCP) | 3 | **0** | **0** | 5 passed / 0 failed every trial | 31 | 0 | clean |
| API healthy — before fix | 5 | 1 every trial | **5** | investigation status partial, 1 failure | – | 0 | 1 false alarm per trial |
| API healthy — after fix | 5 | **0** | **0** | 17 passed / 0 failed / 5 inconclusive probes | – | 0 | clean |

The 5 after-fix API healthy `inconclusive` probes are honest non-verdicts (no numeric field to
negate, no by-id route to read back, no stored quote body). They are recorded in
`apiTesting.probes[]` as `incomplete` and are not findings; the healthy report contains **zero**
`CONFIRMED`/`SUSPECTED` findings (one `uncertain` note in `summary` refers to the suite's
unparsed-suite-failure heuristic, not a defect prediction).

## Agent/test infrastructure failures on healthy controls

- After fix: no blocked, timed-out, crashed or erroneous trials in either healthy control
  (10 CLI + 3 MCP). Every trial produced a complete report.
- CLI exit code is `1` on healthy after-fix runs because `objectiveCompleted` is `false`
  (`partial_objectives`: generated cases that could not be grounded on the live UI). That is a
  completion-status outcome, not an AUT defect and not an infrastructure failure; the session
  does not claim completion it cannot verify.
- One scratch (non-official) web trial on the *defective* variant hung at startup and was
  retried successfully; it was not part of either healthy control. See
  `REPEATED_RUN_RELIABILITY.md`.
- The healthy control false-positive rate is 0/10 CLI trials (0/13 including MCP) on this
  controlled benchmark. This is a small authored set and not a general false-positive guarantee.

## Why the controls are meaningful here

- In the baseline the same detector produced 3 identical false alarms on every healthy web run
  and 1 on every healthy API run; after the fixes those specific mechanisms are gone (see
  `DEFECT_FALSE_POSITIVE_ANALYSIS.md`).
- The healthy run still executes the same 5 / 6 grounded cases, 31 / 35 assertions and the same
  oracles as the defective run; nothing is skipped on the healthy app to make it quiet.
- The `web-lendlog-healthy` app was also the source used for the live resume/cancellation/HITL
  experiments, and never produced a defect finding there either.
