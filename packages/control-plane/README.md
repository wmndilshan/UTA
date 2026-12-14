# `@uta/control-plane`

LangGraph trusted spine and higher-level QA workflows.

## Folders

| Path | Role |
|---|---|
| `graph.ts` | State machine nodes (setup → finish) |
| `runner.ts` | `runCase` entry + checkpoints |
| `planning/` | Planner, skills, self-healing |
| `autonomy/` | Explore, autonomous session, coverage, collection |
| `defects/` | Discovery, investigation, network correlation |
| `visualChange.ts` | Pixel/region change helpers |

Public surface is re-exported from `src/index.ts`. Compat shims at the old flat paths (`./planner`, `./explore`, …) keep internal imports stable.
