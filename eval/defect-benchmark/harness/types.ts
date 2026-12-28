export type ApplicationId = "web-lendlog" | "api-workshop-billing"

export const applicationIdOf = (value: string): ApplicationId => {
  if (value === "web-lendlog" || value === "api-workshop-billing") return value
  throw new Error(`unknown application "${value}"`)
}

/** Run `fn` with a server and stop it afterwards, whether `fn` returned or threw. */
export async function withAutServer<S extends { stop(): Promise<void> }, T>(
  start: () => Promise<S>,
  fn: (server: S) => Promise<T>,
): Promise<T> {
  const server = await start()
  try {
    return await fn(server)
  } finally {
    await server.stop()
  }
}
