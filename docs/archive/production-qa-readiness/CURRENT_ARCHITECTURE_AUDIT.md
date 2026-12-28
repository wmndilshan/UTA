# Phase 18 — Current Architecture Audit

**Date:** 2026-12-14  
**Repo:** `universal-testing-agent` @ `main`  
**Baseline commit before Phase 18 work:** `701e14e` (ScreenBridge integration)

## Public call path (verified in source)

```text
CLI (`apps/cli/src/main.ts` autonomous-test / run)
  or MCP (`apps/mcp`) → Gateway (`packages/gateway`)
    → runAutonomousTestingSession (`packages/control-plane/src/autonomy/autonomousSession.ts`)
      → parseObjective / subgoals (`goals.ts`)
      → observe + discoverFeatures + buildKnowledgeModel (`@uta/testgen`)
      → discoverMultiScreenApplication (`multiScreenDiscovery.ts`)
      → generators (workflows / advanced / observation-grounded)
      → admitGeneratedCases (`caseQualityGate.ts`)          [CONNECTED]
      → buildSchedule (`testScheduler.ts`)                  [NEW Phase 18]
      → runCase graph (`runner` / LangGraph)
      → detectDefectsInTransition + business oracles
      → dedupeDiscoveredDefects (`defectDedupe.ts`)         [NEW Phase 18]
      → investigateDefect (on failures)
      → autonomous-checkpoint.json (`sessionCheckpoint.ts`) [NEW Phase 18]
      → session-report.json + AutonomousSessionReport
```

Android with ScreenBridge:

```text
createDriver (apps/cli/src/compose.ts)
  → ScreenBridgeAndroidDriver (apps/cli/src/androidPreview.ts)
    → AndroidDriver (UiAutomator hierarchy)
    → ScreenBridgeClient (packages/adapter-android/src/screenBridge.ts)
    → optional headed Chromium preview + mark overlays + action flashes
```

## Baseline gates (start of Phase 18)

| Gate | Result | Notes |
|---|---|---|
| `pnpm typecheck` | PASS | |
| `pnpm lint:arch` | PASS | 165 modules |
| `pnpm test:unit` | 14 FAIL / 279 PASS | Missing fixtures after product cleanup (`fixtures/repos`, `phase13`, `phase14`, `phase15`) — restored during Phase 18 |

## Connected vs disconnected

| Capability | Connected to autonomous session? | Notes |
|---|---|---|
| Quality gate (auth/CRUD grounding) | Yes | Phase 17 |
| Observation-grounded generators | Yes | |
| Multi-screen discovery | Yes | |
| Test scheduler + time reserve | Yes | Phase 18 |
| Session checkpoint / resume | Yes | Phase 18; CLI `--resume-from` |
| Defect dedupe | Yes | Phase 18 |
| ScreenBridge preview / bridge input | Yes via CLI compose | Soft-fails if Chromium missing |
| QA tools / investigation | Optional via `--workspace` | |
| Collection workflow | Yes when objective matches | |
| Studio event stream | Partial | Session events exist; not a full Studio contract yet |
| iOS live runtime | No on Linux | Fail-closed adapter |

## Phase 17 issues still relevant

1. **Budget exhaustion** — mitigated by scheduler reserve + `canStartNextCase`.
2. **`objectiveCompleted=false`** — explore subgoal now completes from multi-screen or SKIPPED honestly when budget-protected.
3. **Ungrounded auth cases** — still blocked by quality gate.
4. **Duplicate defect reports** — collapsed by fingerprint dedupe.
5. **Admitted but not executed** — deferred with explicit skip reasons in schedule.

## Highest-impact Phase 18 code changes

1. `packages/control-plane/src/autonomy/testScheduler.ts`
2. `packages/control-plane/src/defects/defectDedupe.ts`
3. `packages/control-plane/src/autonomy/sessionCheckpoint.ts`
4. Wiring in `autonomousSession.ts` + CLI `--resume-from`
5. ScreenBridge preview soft-fail + stderr logging (JSON-safe)
6. Restored missing test fixtures under `fixtures/`

## Audit follow-up (from architecture audit agent)

Resolved after the initial audit snapshot:

| Gap | Status |
|---|---|
| `explore-screens` left PENDING → `objectiveCompleted=false` | Fixed (multi-screen COMPLETED / budget SKIPPED) |
| Tag-only scheduling | Fixed (`testScheduler.ts`) |
| Weak defect dedupe | Fixed (`defectDedupe.ts`) |
| No session checkpoint/resume | Fixed (`sessionCheckpoint.ts` + `--resume-from`) |
| Autonomous `runCase` without `checkpointPath` | Fixed (`case-checkpoints.sqlite` under artifactDir) |
| `budget_exhausted_cases` unused | Wired when deferred past `maxTestCases` / LLM cap |
| Grounded cases labeled `source: "form"` | Now `source: "observation"` |
| Fixtures missing after cleanup | Restored by fixture-restore agent |

Still open / deferred:

- `maxCostUsd` not yet enforced (LLM cost telemetry incomplete)
- `selectRegressionTests` still unused without ImpactReport in autonomy
- Autonomous path does not call `@uta/reporting` `writeRunReport` (raw session JSON only)
- Gate still uses one richest hub observation for admission (not per-case screen)
