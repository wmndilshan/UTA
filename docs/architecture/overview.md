# Execution and package boundaries

The workspace has two entry points and twelve packages. Arrows show direct internal dependencies. The root scripts run TypeScript through tsx and check the workspace with tsc. There are no package build scripts.

```mermaid
graph TD
  MCP --> CLI & Gateway & Tools
  CLI --> Web & Android & iOS & Gateway & Control & Tools & Testgen & Reporting & LLM & CodeIntel & Core
  Gateway --> Control & Tools & Testgen & Reporting & LLM & CodeIntel & Core
  Control --> Tools & Testgen & Reporting & LLM & Core
  Tools --> Core & CodeIntel & APIEngine
  Testgen --> Core & CodeIntel & LLM
  Web --> Core
  Android --> Core
  iOS --> Core
  LLM --> Core
  Reporting --> Core
```

The CLI composition root constructs drivers. Web uses Playwright, Android uses adb or the ScreenBridge HTTP client, and iOS needs a supported macOS host with idb. Core defines domain types and ports. The control plane observes, plans, admits, requests approval, executes and verifies. The scheduler admits grounded cases within the budget. Checkpoints retain completed keys across interruptions. A passing subset cannot establish that a broad objective was completed.

## API ownership

| Entry | Execution path |
| --- | --- |
| CLI `api inspect/run/report/replay` and gateway API tools | The tools registry validates inputs. `specApiTesting.ts` adapts workspace, target and execution policy to the independent SDK. |
| CLI `autonomous-test -p api` and MCP `autonomous_test` with an API target | The control plane validates the same run schema and calls the same adapter. The SDK discovers the spec once, plans from the objective, executes HTTP cases, investigates findings and persists evidence. The control plane adds the session verdict. |
| `api_discover_routes` or `api_run_tests` without a contract | Code intelligence resolves source routes including Express router mounts. Tools execute source-derived probes. Investigation correlates them with UI and Git evidence and can export Playwright regressions. |
| `api_http_request` | A single authorized HTTP request for callers that supply their own assertions. |

The SDK owns contract parsing, normalized operations, generation, workflows, HTTP execution, assertion evaluation, findings, JSON, HTML, JUnit and stored regression replay. A route catalog alone supports smoke checks. Source probes retain their evidence and multi-request checks because source routes lack response contracts. Their result shape is distinct from SDK findings.

## Migration record

- The public `@uta/control-plane` export remains `src/index.ts`. Twelve internal forwarding files were removed. From `src/`, use `planning/{planner,selfHealing,skills}`, `autonomy/{autonomousSession,collectionConfig,collectionWorkflow,coverageIntelligence,explore,goals}` or `defects/{defectDiscovery,defectInvestigation,networkCorrelation}`. External consumers should use the package root.
- New UI runs use `session/` in place of `phase11/` under the run directory. Pass a previous checkpoint file or its containing directory to `--resume-from`. Existing directories and memory records are left intact. New memory tags identify operations.
- Workspace orchestration already delegates every request with a base URL to investigation. The unreachable second execution branch was removed.
- Active tests and helpers use behavior names. Examples include `phase19.evalFindings.test.ts` → `autonomousDefectEvaluation.test.ts`, `phase18.scheduler-dedupe.test.ts` → `schedulerAndDeduplication.test.ts` and `phase9HoldoutApps.ts` → `holdoutApps.ts`. Git records the complete rename list. Test tier suffixes and frozen data paths are unchanged.
- Replay reports expose a skipped count. GREEN covers executable checks only. Inspect skipped cases and rerun multi-request workflows separately. An empty replay returns INCOMPLETE. A mutation replay needs fresh authorization.
- Semantic grounding for record collections lives in `packages/core/src/semantics.ts` and `collections.ts`, with the collection pipeline in `packages/control-plane/src/autonomy/collectionInventory.ts` and `collectionVerification.ts`. See [semantic-grounding.md](semantic-grounding.md) for the model and [collection-testing.md](../development/collection-testing.md) for how to run and extend it. Reads that need to be read-only declare it in the objective; `ParsedObjective.readOnly` keeps write-oriented generators and probes out of the session.
