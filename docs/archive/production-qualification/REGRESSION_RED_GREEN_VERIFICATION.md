# Regression RED/GREEN Verification — Phase 19 (Milestone I)

## Method

For each official after-fix defective trial, its exported regression artifacts are taken **as
written by UTA** and executed independently by `eval/defect-benchmark/harness/red-green.ts`:

- same script bytes, same expectations, against a freshly started **defective** server and a
  freshly started **healthy** server (one server per script per variant, fresh data dirs);
- every script keeps its SHA-256 in the record;
- **RED** is counted only for an assertion failure against a reachable application (exit ≠ 0
  with failed tests and no infrastructure marker). Infrastructure errors
  (`ECONNREFUSED`, missing module, browser launch failure, `fetch failed`, …) are classified
  `INFRASTRUCTURE` and never counted as RED; all runs below started reachable servers and
  produced assertion failures on the defective variant;
- the two variants are never mixed: nothing about the script or its expectations changes
  between the RED and GREEN run.

Official runs were executed in an isolated network namespace (`unshare -n -r`, loopback only)
and logged to `.runs/defect-benchmark/red-green-after-fix-web.log` and
`...-api.log` with full records in `.runs/defect-benchmark/red-green/after-fix/`.

## Web — `REG-SORT-1.spec.ts`

- Source: `.runs/defect-benchmark/trials/web-lendlog-defective--t1--cli/autonomous-report.json`
  (`exportedPlaywrightTests[REG-SORT-1]`), which the session also executed and observed
  failing in-session in all 5 defective trials.
- Script: opens the app (`page.goto(process.env.AUT_BASE_URL ?? …)`), clicks Tools, locates
  the column header by visible text `/^\s*Name ↑\s*$/`, reads the column cells, and asserts
  `column "Name ↑" in asc order`.
- Runner: `node packages/adapter-web/node_modules/playwright/cli.js test regression.spec.ts --reporter=json --workers=1`
  in a scratch directory with `node_modules` symlinked to the adapter's Playwright; `AUT_BASE_URL`
  is the variant's fresh base URL.

| Script | SHA-256 (prefix) | On defective | On healthy |
|---|---|---|---|
| `REG-SORT-1.spec.ts` | `728fdbc1f398` | **RED** (0 passed, 1 failed, exit 1) | **GREEN** (1 passed, 0 failed, exit 0) |

Failure on defective: `column "Name ↑" in asc order; got Spirit level | Safety goggles | Orbital
sander | Ear defenders | Digital caliper | Cordless drill | Claw hammer | Chisel set`.
Passing on healthy: values are `Chisel set | Claw hammer | Cordless drill | Digital caliper |
Ear defenders | Orbital sander | Safety goggles | Spirit level`.

Defects found and fixed in this verification chain (before the official runs):

- The first exported spec was wrong in two ways: it located the header by accessible name
  (which came from a sort control, so it matched nothing) and its comparator was inverted
  (ascending checked as descending). So the first RED/GREEN attempt returned INITIAL/inconclusive
  and then RED on both variants — recorded as a failed verification, not counted. Fixed in
  `packages/testgen/src/playwrightExporter.ts` (visible-text header locator, correct direction
  for `columnSorted`), unit-tested in `packages/testgen/test/groundedOnObservedUi.test.ts` and
  `packages/core/test/columnSorted.test.ts`; the official spec above is the corrected one.

## API — four replay scripts

- Source: `.runs/defect-benchmark/trials/api-workshop-billing-defective--t1--cli/investigation-report.json`
  (`artifacts[]` = `api_regression_1..4.test.js`).
- Scripts are standalone `node:test` files generated per probe finding, using
  `BASE = process.env.AUT_BASE_URL ?? …` and asserting the recorded probe rules against the
  live variant.
- Runner: `node --test --test-reporter=tap <script>`; outcomes parsed from TAP; exit 1 with
  `# fail 1` = RED.

| Script | SHA-256 (prefix) | On defective | On healthy |
|---|---|---|---|
| `api_regression_1.test.js` | `62c6a2b5c942` | **RED** (0 passed, 1 failed) | **GREEN** (1 passed, 0 failed) |
| `api_regression_2.test.js` | `13ce1dcf4039` | **RED** (0 passed, 1 failed) | **GREEN** (1 passed, 0 failed) |
| `api_regression_3.test.js` | `039144d01da3` | **RED** (0 passed, 1 failed) | **GREEN** (1 passed, 0 failed) |
| `api_regression_4.test.js` | `b47104a16f68` | **RED** (0 passed, 1 failed) | **GREEN** (1 passed, 0 failed) |

The four scripts correspond to the four findings (`persistence POST /api/orders`,
`not_found GET /api/orders/:id`, `numeric_boundary POST /api/parts`, `arithmetic_total
POST /api/quotes`). The 5th seeded API defect (`billing-ship-leaves-status-new`) was not
detected and therefore has no regression script; that is the disclosed recall gap.

An earlier scratch API run had a fourth script that failed on both variants because it was
generated from the pre-fix false alarm (invented-id `required_field`); that false alarm is gone
and the official set has only RED/GREEN scripts. The scratch evidence is kept in
`.runs/defect-benchmark/red-green/scratch/`.

## Android — BLOCKED

No Android regression artifact was produced because no Android device was reachable (see
`ANDROID_SCREENBRIDGE_QUALIFICATION.md`). No substitute or scripted driver test is presented
as Android proof.

## Evidence index

- Web: `.runs/defect-benchmark/red-green/after-fix/web-lendlog-defective/` — `REG-SORT-1.spec.ts`,
  `*.defective.output.txt`, `*.healthy.output.txt`, `red-green.json`, `red-green.md`
- API: `.runs/defect-benchmark/red-green/after-fix/api-workshop-billing-defective/` — four scripts and
  their outputs, `red-green.json`, `red-green.md`
- Harness: `eval/defect-benchmark/harness/red-green.ts` (classify + independent runner),
  `packages/testgen/src/playwrightExporter.ts`, `packages/tools/src/api/apiTesting.ts`
  (`renderApiProbeReplay`)
- Session-level reproduction: every after-fix defective trial ran `REG-SORT-1` and failed on
  the column assertion; the web investigation reproduced it twice (2/2 attempts).
