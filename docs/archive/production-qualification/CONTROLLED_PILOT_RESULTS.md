# Controlled Pilot Results — Phase 19 (Milestone N)

## Pilot configuration (what was authorized and bounded)

| Parameter | Setting used in Phase 19 |
|---|---|
| Allowed applications | `web-lendlog` v1.0.0 (web SPA, loopback), `api-workshop-billing` v1.0.0 (HTTP/JSON, loopback). No personal, private or third-party application was touched |
| Allowed origins / routes | Loopback only, ephemeral `127.0.0.1:<port>` per trial, fresh server instance and seed per trial; every trial inside `unshare -n` (no external network). API workspace copied to an isolated `/tmp/uta-phase19-api-*/workspace` outside any git repository |
| Allowed device / package | Linux host + bundled Chromium (Playwright 1.64.1). No Android device/package was reachable; nothing was installed, flashed or modified. iOS not available |
| Read-only vs mutation permissions | Web: session may click/type on the disposable fresh seed; destructive UI steps require human approval (`--allow-destructive` not used). API: `--api-mutations` explicitly enabled against the disposable seed copy. No destructive DB/device commands |
| Maximum duration | UTA default 120 s per session; observed 11–39 s |
| Maximum LLM calls / cost | Default 15 calls / $1; keyless mode → **0 calls, $0** in every trial |
| Maximum test cases | Default 10 (`--max-cases` 1–10 in Stage 9 budget tests); observed admitted/executed 5–6 web cases, 22 API probes |
| Maximum retries | Runner recovery attempts max 2; defect investigation reproduction attempts 2. Observed web recovery retries 0; reproduction 2/2 |
| Allowed tool categories | Public CLI (`autonomous-test`, `investigate`, `run` for HITL), public MCP server (`autonomous_test`, 62 tools advertised). Phase 13 workspace QA tools disabled unless `--workspace` / `UTA_WORKSPACE_ROOT` set (not set) |
| Evidence retention | Ignored `.runs/defect-benchmark/` only: trials, scores, red-green, stage9 transcripts, snapshots, integrity logs. Tracked checkout untouched |
| Human approval requirements | Interactive `TerminalHuman` for destructive steps; unattended runs cannot approve; `--approval-timeout` falls back to rejection/skip; `--bridge-input` unused; secrets never entered or logged |

## Pilot modes exercised

| Mode | How it was run | Result |
|---|---|---|
| Read-only discovery | Web `autonomous-test` (all official trials); API `investigate` route discovery | 5 screens + 4 features (web); 11 routes (API) every trial |
| Safe autonomous testing | Web keyless sessions on disposable seeds; API probes with `--api-mutations` on disposable copy | Web: 6/6 admitted cases executed per defective trial (5 pass, 1 assertion fail); API: 22/22 probes per trial (13 pass / 4 fail / 5 inconclusive defective; 17/0/5 healthy) |
| Explicitly authorized stateful testing | HITL approved destructive click (`fixtures/web` case, interactive, approval recorded); API `POST`/`PATCH` probes on disposable state; resume sequences that include the state-changing create case | Approval recorded only when human typed `a`; rejected/timeout made no action; resume executed create exactly once |

## Pilot evidence checklist

| Verification | Evidence | Status |
|---|---|---|
| Session initialization | `sessionId`, `startedAt`, `target/platform`, fresh server URL and seed per trial in `trial.json`; discovery in `autonomous-report.json` | PASS |
| Target validation | Dataset freeze verified before every trial; variant digest recorded; API workspace digest re-checked after copy to `/tmp`; `isolationViolations` empty | PASS |
| Test execution | 26 official trials complete: web 5+5 CLI, 3+3 MCP; API 5+5 CLI; all produced reports; 0 blocked/timeout/error | PASS |
| Error handling | API unknown id 500 → `not_found` finding; failed launch/driver loss → `driver_lost` stop with pending cases, no false completion; HITL unattended → blocked; time budget → `budget_exhausted_time` | PASS |
| Defect reporting | Web 1 suspected TP/trial (precision 100%, recall 12.5%); API 4 TP/trial (precision 100%, recall 80%); healthy controls 0 findings | PASS with recall limits disclosed |
| Cancellation | SIGTERM/browser loss mid-session: session stops with `driver_lost`, checkpoint keeps only completed case, resume finishes pending cases; approval timeout cancels safely | PASS |
| Artifact generation | 26/26 official reports pass `reportIntegrity.py`: per-case HTML/JSON/JUnit, session index.html + junit.xml, checkpoints, exported specs/replays; API JSON + replay scripts | PASS (gaps: no env block/warnings array in session report; API has no HTML/JUnit) |
| Final status | Every after-fix web session reports `partial_objectives` / `objectiveCompleted=false` (7 ungrounded generated cases); narrow "Find bugs and report defects" objective reports `all_objectives_completed` only when its predicate is met; no false completion claim observed | PASS |

## Capability classification for the pilot

| Class | Capabilities |
|---|---|
| **Verified capability** | Web autonomous navigation/form/search execution and grounded assertions (on controlled seeded app); HTTP API route discovery and contract probes (status, arithmetic, boundary, persistence, not-found); defect scoring (preserved scorer); independent RED/GREEN regression replay (web Playwright spec, API node:test scripts); real MCP stdio execution matching CLI; HITL approval/timeout/ambiguous-target on controlled web fixture; case-cap/time-budget stops, checkpoint resume without repeating completed cases; report artifact integrity |
| **Partially verified** | Web defect recall (1 of 8 seeded; 12.5%) and generated-case grounding (6 of 13 admitted); API recall 4 of 5 (ship-state rule not inferred); API HITL and API-over-MCP protocol (tools exist; no live scenario); report data completeness (environment/warnings gaps; API lacks HTML/JUnit); LLM-mode behaviour (unit-tested only, never paid-live); false-positive rate generalisation (0 observed on 26 controlled trials only) |
| **Blocked capability** | Real Android autonomous QA; Android ScreenBridge preview/grounding/actions; Android HITL, resume, regression RED/GREEN; Android over MCP; iOS real runtime (macOS/iOS host required) |
| **Unsupported capability** | API investigation checkpoint/resume (`investigate` has no resume); iOS on Linux |

## Pilot verdict and restrictions

The bounded pilot is **operationally usable for a controlled pilot** with these restrictions:

- Only authorized applications and loopback/isolated origins; fresh disposable state per run;
  do not point it at production or personal data.
- For mutating API probes, require explicit `--api-mutations` (or `includeApiMutations` via MCP)
  and a disposable/test database.
- For web destructives, keep `--allow-destructive` off; use interactive HITL or accept blocking;
  set `--approval-timeout` when a human may walk away.
- Do not use it as a completeness guarantee for functional coverage: on the seeded apps it
  found 1/8 web defects and 4/5 API defects, and skipped 7/13 web generated cases as
  ungrounded. It is a defect *detector* with high measured precision, not a full QA substitute.
- Run only keyless until a paid model mode has been qualified separately; no paid run was
  authorized in Phase 19.
- Do not use for Android/iOS claims until real devices/runtimes are attached and qualified.
