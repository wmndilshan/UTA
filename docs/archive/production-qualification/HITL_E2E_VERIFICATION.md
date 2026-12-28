# Human-in-the-Loop E2E Verification — Phase 19 (Milestone L)

All scenarios were exercised with the **real CLI** (`apps/cli/src/main.ts`) against the local
static web fixture (`fixtures/web/server.mjs 4321`, pages `index.html` with a destructive
"Delete account" button and `ambiguous-save.html` with three "Save" buttons) in keyless mode
(`UTA_ENV_FILE` = empty file; no API keys). Raw transcripts are preserved under
`.runs/defect-benchmark/stage9/transcripts/`; the case files used are in `.runs/defect-benchmark/stage9/cases/`.

## Scenarios and results

| # | Scenario | Command shape | Observed result | Transcript |
|---:|---|---|---|---|
| A | Approval required (unattended destructive step) | `run fixtures/cases/web-destructive.yaml -p web --url … --no-interactive -m review-destructive` | **BLOCKED**: `destructive step needs approval … run is unattended; use --allow-destructive or an interactive run`; no action taken; exit 1 | `A-unattended-destructive.txt` |
| B | Approval accepted | same with `--interactive`, stdin `a` | prompt shows `APPROVAL NEEDED … risk: destructive`; `approval: approved by human`; `tap button "Delete account" → ok`; `verify: passed`; **PASSED**; exit 0 | `B-approved.txt` |
| C | Approval rejected | same with `--interactive`, stdin `r` | `approval: rejected by human`; step **SKIPPED**; `INCOMPLETE 0/1 steps passed`; exit 1 | `C-rejected.txt` |
| D | Approval timeout | same with `--interactive --approval-timeout 600`, stdin held open with no input | after 600 ms: `No answer within 600 ms — taking the safe choice (nothing is approved).`; `approval: rejected by human: no answer within 600 ms`; step **SKIPPED**; exit 1 | `D-timeout.txt` |
| E | Ambiguous target, unattended | `run …web-ambiguous-save.yaml … --no-interactive` | step **INCOMPLETE**; false self-healing rejected (`False healing rejected: ambiguous candidates "Save" (90%) vs "Save" (90%)`); nothing tapped | `E-ambiguous-unattended.txt` |
| F | Ambiguous target, human picks candidate 2 | same with `--interactive`, stdin `2` | prompt lists `[1] button "Save" in form "Profile"`, `[2] … "Preferences"`, `[3] … "Account"`; `plan: tap button "Save" (human-selected target)`; **PASSED** against `"Preferences saved" is shown` | `F-ambiguous-picked.txt` |
| F2 | Ambiguous target, human skips | same with `--interactive`, stdin `skip` | `INCOMPLETE`; nothing tapped | `F2-ambiguous-skipped.txt` |
| G | Session resumed after intervention | graph + live resume (below) | resumed session skips completed case, re-observes the live app and continues | see `SESSION_COMPLETION_AND_RESUME.md` |

Earlier trap in the first run of E/F: the `--url` was pointed at the site root (`index.html`)
instead of `/ambiguous-save.html`, so the "Save" button genuinely did not exist. That run was a
test-setup error, corrected, and the transcripts above are from the corrected run.

## Fixes made because of these tests

1. **Approval timeout did not exist.** `TerminalHuman` waited on `readline` indefinitely; a
   prompt nobody answered hung the session forever. Added `--approval-timeout <ms>` to `run`
   and `autonomous-test`: one deadline covers all prompts of a request (so an "edit" follow-up
   cannot wait forever); on expiry the request takes the **safe answer** — for approvals
   `{ decision: "reject", note: "no answer within <ms> ms" }`, for guidance/target selection
   skip, for case review approve nothing, for human action `done: false`. Nothing is ever
   approved by silence; the graph records `rejected by human: no answer within 600 ms`.
   Implemented in `apps/cli/src/human.ts` with the shared `safeDefaultAnswer` in
   `packages/control-plane/src/humanTimeout.ts` (the unattended runner path now uses the same
   function). Unit tests: `apps/cli/test/human.test.ts` (4 tests: approval timeout, guidance
   timeout, review-cases timeout, typed answer in time).
2. **Ambiguity check with the real DOM.** The fixture confirmed the existing behaviour: with
   three identically named buttons the heuristic never silently picks one (unattended
   INCOMPLETE; interactive asks and uses the selected element, `plannedBy: "human"`).

## Scope and safety properties checked

- **Correct approval scope**: only the destructive step raised `APPROVAL NEEDED` with
  `risk: destructive`; the preceding `launch` step was not gated. Approval is attached to the
  step record (`approvals: [{ decision: "approved", source: "human", risk: "destructive" }]`).
- **No unintended action before approval**: in A, C, D and F2 the target page's state never
  showed the action's effect (step skipped/blocked); the delete action ran only in B.
- **Fresh observation after human selection/resume**: the graph re-resolves the human-selected
  element against the current snapshot (`selected element … is no longer in the current
  snapshot` guards staleness) and the session resume re-observes the live app before running
  the pending cases.
- **Accurate final status**: A → `blocked`; B/F → `passed`; C/D/F2 → step `skipped` /
  `incomplete`; F → `passed` only because `"Preferences saved" is shown` became true.

## Existing deterministic coverage that remains green

`packages/control-plane/test/graph.test.ts`: `blocks destructive steps when nobody can approve`,
`asks a person for destructive steps and records human approval`, `stops when the reviewer
rejects`, `asks for approval at every mutating step in step-by-step mode`, `waits for a person
on human steps`, `routes password entry to the human and never performs or reports the secret`,
`asks the person to solve CAPTCHA without relaunching the browser`, `asks a person to unlock,
then continues`.
`packages/control-plane/test/ambiguousHitl.test.ts`: `asks a human to pick among Save
buttons and resumes with the chosen element`, `fails safely when unattended and targets are
ambiguous`.

All run in `pnpm check` (record: `.runs/defect-benchmark/baseline/check-after.log`).

## Not verified live

- Human-in-the-loop over **Android** (device unavailable; see
  `ANDROID_SCREENBRIDGE_QUALIFICATION.md`).
- Human-in-the-loop over a **real terminal TTY** with interactive line editing; transcripts use
  piped stdin with `--interactive`, which drives the same `TerminalHuman` code path. The
  timeout was also verified in the unit test with an open, silent stream.
