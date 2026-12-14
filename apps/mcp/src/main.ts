import { loadEnv } from "@uta/cli/env"
loadEnv()
import { resolve } from "node:path"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createDriver } from "@uta/cli/compose"
import { Gateway } from "@uta/gateway"
import { createMcpServer } from "./server"

/** MCP over stdio: exposes the gateway catalogue (browser + Phase 13 QA tools). */
const gateway = new Gateway({
  createDriver,
  casesDir: resolve(process.env.UTA_CASES_DIR ?? "testcases"),
  runsDir: resolve(process.env.UTA_RUNS_DIR ?? ".runs"),
  stateDir: resolve(process.env.UTA_STATE_DIR ?? ".uta"),
  workspaceRoot: resolve(process.env.UTA_WORKSPACE_ROOT ?? process.cwd()),
  allowInteractiveApproval: process.env.UTA_ALLOW_HITL === "1",
})

const server = createMcpServer(gateway)

process.on("SIGINT", () => void gateway.close().finally(() => process.exit(0)))
await server.connect(new StdioServerTransport())
