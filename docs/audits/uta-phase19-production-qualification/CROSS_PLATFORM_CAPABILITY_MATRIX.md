# Cross-Platform Qualification Matrix — Phase 19 (Milestone Q)

## Status definitions used here

- **REAL_E2E_VERIFIED** — executed through the public CLI/MCP against a live server/browser
  (real Chromium, real HTTP) on the Phase 19 controlled seeded applications, with preserved
  evidence. *No third-party production app was tested; the scope is the controlled benchmark.*
- **CONTROLLED_FIXTURE_VERIFIED** — executed through the public CLI against a minimal locally
  authored fixture page (here: the HITL destructive/ambiguous pages), not the seeded benchmark.
- **CONTRACT_TESTED_ONLY** — covered by deterministic unit/contract tests (explicitly not a
  live E2E claim).
- **PARTIALLY_VERIFIED** — some live evidence but material parts unverified.
- **BLOCKED** — could not be executed (missing hardware/runtime; see reason).
- **UNSUPPORTED** — no implementation path for this capability.

## Matrix

| Capability | Web | API | Android | iOS |
|---|---|---|---|---|
| Target discovery | **REAL_E2E_VERIFIED** — live Chromium: 5 screens (Dashboard, Loans, Members, Tools, Rules) + 4 features discovered in 5/5 trials (`BLIND_WEB_QA_EVALUATION.md`) | **REAL_E2E_VERIFIED** — 11 routes discovered incl. `:id` and action route; 22 probes/trial ×10 (`LIVE_API_AUTONOMOUS_E2E.md`) | **BLOCKED** — no device attached; Wi-Fi `192.168.1.5:5555` no route; ScreenBridge `:3210` refused (`ANDROID_SCREENBRIDGE_QUALIFICATION.md`) | **BLOCKED** — no macOS/iOS runtime on this Linux host; `idb` driver fails closed; no iOS claim |
| Autonomous planning | **REAL_E2E_VERIFIED** — 13 generated → 6 admitted → 6 scheduled; grounded create/search/nav + oracle regression (`autonomous-report.json`) | **REAL_E2E_VERIFIED** — per-route probes: status, persistence, record-state, numeric boundary, arithmetic (`apiTesting.probes[]`) | **BLOCKED** | **BLOCKED** |
| Generated case execution | **REAL_E2E_VERIFIED** — 6/6 admitted cases executed in every defective trial (5 passed, 1 failed `REG-SORT-1`); 5/5 healthy | **REAL_E2E_VERIFIED** — 22/22 probes executed every trial (13 pass / 4 fail / 5 inconclusive) | **BLOCKED** | **BLOCKED** |
| Assertions | **REAL_E2E_VERIFIED** — 35 assertions/trial (defective) incl. `columnSorted`, list-row, search and form checks | **REAL_E2E_VERIFIED** — probe checks assert status classes, arithmetic invariant, read-back equality, listing membership; detail preserved per finding | **BLOCKED** | **BLOCKED** |
| Defect detection | **REAL_E2E_VERIFIED** — 1 suspected `sorting_inaccuracy` @ Tools in 5/5; precision 100%, recall 12.5% | **REAL_E2E_VERIFIED** — 4 findings/trial (2 confirmed, 2 suspected); precision 100%, recall 80% | **BLOCKED** | **BLOCKED** |
| Regression replay | **REAL_E2E_VERIFIED** — `REG-SORT-1.spec.ts` RED on defective / GREEN on healthy (Playwright runner) | **REAL_E2E_VERIFIED** — 4 `api_regression_*.test.js` all RED defective / GREEN healthy (`node --test`) | **BLOCKED** — no Android artifact | **BLOCKED** |
| HITL | **CONTROLLED_FIXTURE_VERIFIED** — real CLI transcripts: approval required/accepted/rejected/timeout 600 ms, ambiguous pick/skip; 9 run reports consistent (`HITL_E2E_VERIFICATION.md`) | **CONTRACT_TESTED_ONLY** — shared approval policy and runner tested; `investigate` live flow ran no interactive HITL scenario | **BLOCKED** | **BLOCKED** |
| MCP execution | **REAL_E2E_VERIFIED** — official MCP SDK over stdio, 62 tools listed, `autonomous_test` executed 3+3 trials matching CLI exactly (`CLI_MCP_EXECUTION_PROOF.md`) | **CONTRACT_TESTED_ONLY** — `investigate_failures`/`investigate_defect` advertised in the live `tools/list`; no live API investigation call over MCP | **BLOCKED** | **BLOCKED** |
| Session resume | **REAL_E2E_VERIFIED** — case-cap resume, 3-step stop/resume/stop/resume without repeated mutations, SIGTERM/browser-loss resume (`SESSION_COMPLETION_AND_RESUME.md`) | **UNSUPPORTED** — `investigate` path has no checkpoint/resume | **BLOCKED** | **BLOCKED** |

## Supporting contract-level evidence (not runtime rows)

- **Android**: `packages/adapter-android/test/screenBridge.test.ts` (wireless serial detection,
  adb-remote vs signaling flavour, device selection, bare-WebRTC rejection),
  `uiautomator.test.ts`, `adbErrors.phase16.test.ts`, `mobileCrash.phase16.test.ts`, and
  capability truthfulness in `deviceCapabilities.ts` — **CONTRACT_TESTED_ONLY**.
  CLI preview and `--bridge-input` opt-in code paths are in `apps/cli/src/androidPreview.ts` /
  `compose.ts`; not exercised live.
- **iOS**: `packages/adapter-ios` (`IdbDriver`, `idbClient`) has contract tests
  (`packages/adapter-ios/test/ios.test.ts`) and fails closed without `idb`; no macOS/iOS
  runtime exists on this host — **BLOCKED / UNSUPPORTED** for real execution. No iOS result is
  claimed.
- **ScreenBridge**: host directory `../ScreenBridge` exists; no service was running at
  `127.0.0.1:3210`, no device reachable at `192.168.1.5:5555`; wireless ADB was not enabled or
  modified. Evidence log: `.runs/phase19/stage6/android-host-check.txt`.

## Bottom line

- Web: real E2E verified for 8 of 9 capabilities (HITL on controlled fixture).
- API: real E2E verified for 6 of 9; HITL and MCP execution contract-tested only; resume
  unsupported.
- Android: **BLOCKED** — zero live evidence in this phase.
- iOS: **BLOCKED** — zero live evidence; not supported on Linux.
