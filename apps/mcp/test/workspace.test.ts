import { describe, expect, it } from "vitest"
import { join } from "node:path"
import { workspaceRootFromEnv } from "../src/workspace"

describe("MCP workspace for QA tooling", () => {
  it("is none unless the server was started with one", () => {
    // Before: the server's own working directory was taken as the workspace, so every
    // autonomous_test call ran test discovery, git and the workspace's tests there unasked.
    expect(workspaceRootFromEnv({})).toBeUndefined()
    expect(workspaceRootFromEnv({ UTA_WORKSPACE_ROOT: "" })).toBeUndefined()
    expect(workspaceRootFromEnv({ UTA_WORKSPACE_ROOT: "   " })).toBeUndefined()
  })

  it("is the configured directory when one is given", () => {
    expect(workspaceRootFromEnv({ UTA_WORKSPACE_ROOT: join("/srv", "checkout") })).toBe(join("/srv", "checkout"))
    expect(workspaceRootFromEnv({ UTA_WORKSPACE_ROOT: ` ${join("/srv", "checkout")} ` })).toBe(join("/srv", "checkout"))
  })
})
