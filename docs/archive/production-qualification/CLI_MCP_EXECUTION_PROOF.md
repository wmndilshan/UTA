# CLI and MCP Execution Proof — Phase 19 (Milestone G)

## What was executed

- **Public CLI**: every official trial runs `apps/cli/src/main.ts` as a child process
  (`node --liftoff-only --import tsx apps/cli/src/main.ts …`), exactly the commands recorded in
  each `trial.json` (`autonomous-test -p web --url … --objective … --json` or
  `investigate <workspace> --objective … --url … --api-mutations --json`).
- **Public MCP server over real stdio**: `apps/mcp/src/main.ts` is spawned as a child process by
  the official `@modelcontextprotocol/sdk` client (`Client` + `StdioClientTransport`, resolved
  from `apps/mcp/package.json` by `eval/defect-benchmark/harness/mcpClient.ts`). The client performs a
  real `initialize`, `tools/list` and `tools/call` for `autonomous_test` with
  `{ target: { platform: "web", baseUrl }, objective }` — the same inputs as the CLI web case
  (`stdin`/`stdout` JSON-RPC over pipes, `stderr` captured, 240 s timeout).
- No mocks, no in-process gateway calls, no listing-only check: all results come from the
  spawned server's tool result (`stdout.json` = the parsed tool content) and the stored
  `autonomous-report.json`.

## Official MCP trials (after-fix sources `2d0e6a40…`)

3 trials per case on `web-lendlog-defective` and `web-lendlog-healthy`:
`.runs/defect-benchmark/trials/web-lendlog-{defective,healthy}--t{1,2,3}--mcp/`.
Each `trial.json` records `entry: "mcp"`, the server command, `mcp.toolNames` (62 tools),
`mcp.isError: false`, `mcp.timedOut: false`, plus the dataset/variant/source digests.

| Tool-list / call measure | Result (all 6 trials) |
|---|---|
| Tools advertised (`tools/list`) | 62, including `autonomous_test`, `investigate_failures`, `investigate_defect`, `device_*`, `run_case`, `explore`, `api_*` |
| `tools/call autonomous_test` error | none (`isError: false`) |
| Timeout | none (`timedOut: false`) |
| Workspace passed | none (default; QA tooling off, same as CLI without `--workspace`) |
| Report written | full session report in `autonomous-report.json`, identical shape to CLI |

## CLI vs MCP consistency (same case, trial index, dataset, environment)

Compared outcome signatures (stopping reason, objective completion, every case key+status,
defect tuples, exported tests, assertions evaluated, LLM calls, generated count, screen count):
`.runs/defect-benchmark/cli-mcp-consistency.json` — **6/6 pairs match exactly**.

| Case | Trial | CLI cases (passed/failed) | MCP cases (passed/failed) | Defects (both) | Assertions | Match |
|---|---:|---|---|---|---:|---|
| web-lendlog-defective | 1 | 6 (5/1), `REG-SORT-1` failed | 6 (5/1), `REG-SORT-1` failed | 1 suspected `sorting_inaccuracy` | 35 | yes |
| web-lendlog-defective | 2 | same | same | same | 35 | yes |
| web-lendlog-defective | 3 | same | same | same | 35 | yes |
| web-lendlog-healthy | 1 | 5 (5/0) | 5 (5/0) | none | 31 | yes |
| web-lendlog-healthy | 2 | same | same | none | 31 | yes |
| web-lendlog-healthy | 3 | same | same | none | 31 | yes |

Timing: MCP defective trials ~37–39 s vs CLI ~36–37 s; MCP healthy ~20 s vs CLI ~19–21 s.
Exit codes differ by wrapper convention only: CLI exits `1` when `objectiveCompleted` is false;
the MCP trial record sets `exitCode: 0` when the tool call itself succeeded (`isError: false`).
The report content is identical.

## CLI/MCP behaviour consistency beyond this case

- Both entry points call the same `runAutonomousTestingSession` implementation with the same
  defaults (50 actions, 10 test cases, 120 s, no model in keyless mode).
- The one earlier MCP-specific defect found and fixed: the MCP server previously treated its
  own working directory as an implicit workspace, so `autonomous_test` would run Phase 13 QA
  tools (test discovery, git, workspace tests) in whatever directory the host launched it.
  Now `apps/mcp/src/main.ts` only sets `workspaceRoot` when `UTA_WORKSPACE_ROOT` is set
  (`apps/mcp/src/workspace.ts`; unit tests in `apps/mcp/test/workspace.test.ts`).
- Verified: MCP tools/list and `autonomous_test` result (`eval/defect-benchmark/harness/mcpClient.ts`),
  the tool catalogue (`packages/gateway/src/gateway.ts`), and `apps/mcp/test/mcp.test.ts`
  inside `pnpm check`.

## Not verified via MCP

- API investigation over MCP (`investigate_failures` / `investigate_defect` tools exist in the
  catalogue; the live API evaluation used the CLI `investigate` command). Marked
  `CONTRACT_TESTED_ONLY` for API-MCP in the capability matrix.
- Android over MCP (no device; see `ANDROID_SCREENBRIDGE_QUALIFICATION.md`).
