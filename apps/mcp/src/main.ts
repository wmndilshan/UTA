import { loadEnv } from "@uta/cli/env"
loadEnv()
import { resolve } from "node:path"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createDriver } from "@uta/cli/compose"
import { Gateway } from "@uta/gateway"
import { createMcpServer } from "./server"
import { workspaceRootFromEnv } from "./workspace"

/** MCP over stdio: exposes the gateway catalogue (browser + Phase 13 QA tools). */
const workspaceRoot = workspaceRootFromEnv(process.env)
const gateway = new Gateway({
  createDriver,
  casesDir: resolve(process.env.UTA_CASES_DIR ?? "testcases"),
  runsDir: resolve(process.env.UTA_RUNS_DIR ?? ".runs"),
  stateDir: resolve(process.env.UTA_STATE_DIR ?? ".uta"),
  // QA tooling runs only for a caller that names a workspace, or a server started with one.
  ...(workspaceRoot ? { workspaceRoot: resolve(workspaceRoot) } : {}),
  allowInteractiveApproval: process.env.UTA_ALLOW_HITL === "1",
})

const server = createMcpServer(gateway)

process.on("SIGINT", () => void gateway.close().finally(() => process.exit(0)))
await server.connect(new StdioServerTransport())
