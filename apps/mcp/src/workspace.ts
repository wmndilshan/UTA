/**
 * The workspace the MCP server offers to QA tooling (test discovery, git, the workspace's own
 * tests, memory). Opt-in, as it is on the CLI (`--workspace`): the directory the server happens
 * to be started from is not a workspace anybody asked to inspect.
 */
export function workspaceRootFromEnv(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.UTA_WORKSPACE_ROOT?.trim()
  return configured ? configured : undefined
}
