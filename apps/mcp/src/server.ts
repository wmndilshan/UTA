import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { readFile } from "node:fs/promises"
import { z } from "zod"
import type { Gateway } from "@uta/gateway"

export function createMcpServer(gateway: Gateway): McpServer {
  const server = new McpServer({ name: "universal-testing-agent", version: "0.1.0" })

  for (const tool of gateway.tools) {
    const shape = tool.inputSchema instanceof z.ZodObject ? (tool.inputSchema.shape as z.ZodRawShape) : {}
    server.registerTool(
      tool.name,
      {
        description: `${tool.description} (risk: ${tool.risk})`,
        inputSchema: shape,
        annotations: {
          readOnlyHint: tool.risk === "readOnly",
          destructiveHint: tool.risk === "destructive",
        },
      },
      async (input: unknown) => {
        try {
          const result = await gateway.call(tool.name, input)
          const text = { type: "text" as const, text: JSON.stringify(result, null, 2) }
          // A grounded screen is only useful when the caller can see the numbered boxes.
          const image = (result as { grounding?: { image?: string } } | undefined)?.grounding?.image
          if (!image) return { content: [text] }
          return { content: [text, { type: "image" as const, mimeType: "image/png", data: (await readFile(image)).toString("base64") }] }
        } catch (error) {
          return { isError: true, content: [{ type: "text" as const, text: String(error instanceof Error ? error.message : error) }] }
        }
      },
    )
  }

  return server
}

