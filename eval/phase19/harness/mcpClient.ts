/**
 * A real client of UTA's public MCP server, over stdio: spawns the server as a child process,
 * connects with the official SDK client, and calls a tool. Nothing stands in for the server — it
 * is the one an MCP host launches (`apps/mcp/src/main.ts`).
 */
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { REPO_ROOT } from "./variants"

export interface McpToolCall {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  tool: string
  arguments: Record<string, unknown>
  timeoutMs: number
}

export interface McpToolOutcome {
  /** Every tool the server advertises. */
  toolNames: string[]
  /** The server's answer, parsed when it is JSON, exactly as the SDK client received it. */
  result: unknown
  isError: boolean
  durationMs: number
  stderr: string
  timedOut: boolean
}

interface SdkClient {
  connect(transport: unknown): Promise<void>
  listTools(): Promise<{ tools: Array<{ name: string }> }>
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{ content?: unknown; isError?: boolean }>
  close(): Promise<void>
}

interface SdkTransport {
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void }
  close(): Promise<void>
}

/** Loads a module of the MCP SDK: a dependency of the MCP app, not of the repository root. */
async function sdkModule<T>(module: string): Promise<T> {
  const require = createRequire(join(REPO_ROOT, "apps/mcp/package.json"))
  return (await import(pathToFileURL(require.resolve(module)).href)) as T
}

export async function callToolOverStdio(call: McpToolCall): Promise<McpToolOutcome> {
  const { Client } = await sdkModule<{ Client: new (info: { name: string; version: string }, options: { capabilities: Record<string, never> }) => SdkClient }>("@modelcontextprotocol/sdk/client/index.js")
  const { StdioClientTransport, getDefaultEnvironment } = await sdkModule<{
    StdioClientTransport: new (options: { command: string; args: string[]; cwd: string; env: Record<string, string>; stderr: "pipe" }) => SdkTransport
    getDefaultEnvironment: () => Record<string, string>
  }>("@modelcontextprotocol/sdk/client/stdio.js")

  const started = Date.now()
  // The SDK's default environment is a small safe allow-list (PATH, HOME, …): nothing else from
  // this process reaches the server unless it is named in the call.
  const transport = new StdioClientTransport({ command: call.command, args: call.args, cwd: call.cwd, env: { ...getDefaultEnvironment(), ...call.env }, stderr: "pipe" })
  let stderr = ""
  transport.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString()
  })
  const client = new Client({ name: "uta-phase19-evaluation", version: "1.0.0" }, { capabilities: {} })
  let timer: NodeJS.Timeout | undefined
  let timedOut = false
  try {
    await client.connect(transport)
    const toolNames = (await client.listTools()).tools.map(tool => tool.name)
    const answer = await Promise.race([
      client.callTool({ name: call.tool, arguments: call.arguments }),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          timedOut = true
          resolve(null)
        }, call.timeoutMs)
      }),
    ])
    const durationMs = Date.now() - started
    if (answer === null) return { toolNames, result: null, isError: true, durationMs, stderr, timedOut }
    const text = (answer.content as Array<{ type: string; text?: string }> | undefined)?.find(piece => piece.type === "text")?.text ?? ""
    let result: unknown = text
    try {
      result = JSON.parse(text)
    } catch {
      /* not JSON: the text is kept as is */
    }
    return { toolNames, result, isError: Boolean(answer.isError), durationMs, stderr, timedOut: false }
  } finally {
    clearTimeout(timer)
    await client.close().catch(() => undefined)
  }
}

/** How the public MCP server is launched, shown in each trial record. */
export function mcpServerCommand(): string[] {
  return [process.execPath, "--liftoff-only", "--import", "tsx", join(REPO_ROOT, "apps/mcp/src/main.ts")]
}
