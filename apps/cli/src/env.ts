import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { config } from "dotenv"

/**
 * Robust environment discovery and initialization for UTA CLI and MCP tools.
 * Searches upward from:
 * 1. UTA_ENV_FILE if explicitly set
 * 2. Current working directory and its parents
 * 3. The package/monorepo location where the application is installed
 *
 * This ensures credentials and configuration in .env are reliably detected
 * whether invoked from workspace root, a subproject, a test app, or CI,
 * without leaking credentials into logs or command lines.
 */
export function loadEnv(customStartDir?: string): { loaded: boolean; path?: string } {
  if (process.env.UTA_ENV_FILE && existsSync(process.env.UTA_ENV_FILE)) {
    config({ path: process.env.UTA_ENV_FILE })
    return { loaded: true, path: process.env.UTA_ENV_FILE }
  }

  const here = dirname(fileURLToPath(import.meta.url))
  const startDirs = [
    customStartDir,
    process.cwd(),
    resolve(here, "../../.."), // Monorepo root from apps/cli/src
    here,
  ].filter((d): d is string => Boolean(d))

  for (const start of startDirs) {
    let curr = resolve(start)
    while (true) {
      const candidate = resolve(curr, ".env")
      if (existsSync(candidate)) {
        config({ path: candidate })
        return { loaded: true, path: candidate }
      }
      const parent = dirname(curr)
      if (parent === curr) break
      curr = parent
    }
  }

  return { loaded: false }
}

