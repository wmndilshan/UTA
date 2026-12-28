import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../../packages/tools/test/tempDir"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { Gateway } from "@uta/gateway"
import { createMcpServer } from "../src/server"

describe("MCP Server Integration (Model Context Protocol)", () => {
  // Built in beforeAll, not in the describe body: a throw during collection would skip teardown.
  let gateway: Gateway

  beforeAll(() => {
    const dir = tempDir("uta-mcp-test-")
    gateway = new Gateway({
      createDriver: () => { throw new Error("not implemented for unit test") },
      casesDir: join(dir, "cases"),
      runsDir: join(dir, "runs"),
      stateDir: join(dir, "state"),
    })
  })

  it("exposes tools, schemas and handles tool invocations via MCP client transport", async () => {
    const server = createMcpServer(gateway)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

    const client = new Client(
      { name: "test-client", version: "1.0.0" },
      { capabilities: {} }
    )

    await server.connect(serverTransport)
    await client.connect(clientTransport)

    // 1. Discover registered tools
    const toolsResult = await client.listTools()
    const toolNames = toolsResult.tools.map(t => t.name)

    expect(toolNames).toContain("device_observe")
    expect(toolNames).toContain("device_act")
    expect(toolNames).toContain("list_targets")
    expect(toolNames).toContain("detect_captcha")
    expect(toolNames).toContain("run_case")
    expect(toolNames).toContain("explore")
    // Workspace QA tools
    expect(toolNames).toContain("command_run")
    expect(toolNames).toContain("git_status")
    expect(toolNames).toContain("test_discover")
    expect(toolNames).toContain("memory_search")
    expect(toolNames).toContain("process_start")

    // Check risk annotations in description
    const observeTool = toolsResult.tools.find(t => t.name === "device_observe")
    expect(observeTool?.description).toContain("risk: readOnly")

    // 2. Invoke a read-only tool: list_targets
    const listResult = await client.callTool({
      name: "list_targets",
      arguments: { platform: "web" },
    })

    expect(listResult.isError).toBeFalsy()
    const content = (listResult.content as any[])[0]
    expect(content.type).toBe("text")
    const targets = JSON.parse(content.text)
    expect(targets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ platform: "web", target: "chromium" }),
      ])
    )

    // 3. Invoke detect_captcha tool
    const captchaResult = await client.callTool({
      name: "detect_captcha",
      arguments: {},
    })

    expect(captchaResult.isError).toBeFalsy()
    const captchaContent = (captchaResult.content as any[])[0]
    const captchaData = JSON.parse(captchaContent.text)
    expect(captchaData).toMatchObject({ detected: false })

    // 4. Workspace tools: command + memory via MCP
    const cmdResult = await client.callTool({
      name: "command_run",
      arguments: { executable: "echo", args: ["fixture-mcp"], purpose: "mcp unit" },
    })
    expect(cmdResult.isError).toBeFalsy()
    const cmdText = ((cmdResult.content as any[])[0]).text as string
    expect(cmdText).toMatch(/fixture-mcp/)

    const memStore = await client.callTool({
      name: "memory_store",
      arguments: {
        scope: "qa",
        title: "MCP unit memory",
        content: "stored via in-memory MCP",
        repositoryId: "mcp-unit",
        confidence: "reported",
      },
    })
    expect(memStore.isError).toBeFalsy()

    const memSearch = await client.callTool({
      name: "memory_search",
      arguments: { query: "MCP unit", repositoryId: "mcp-unit" },
    })
    expect(memSearch.isError).toBeFalsy()
    expect(((memSearch.content as any[])[0]).text as string).toMatch(/MCP unit memory/)

    await client.close()
    await server.close()
  })
})

