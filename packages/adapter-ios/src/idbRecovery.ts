import { existsSync, statSync, unlinkSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Repairs stuck idb states on macOS runners:
 * 1. Stale lockfiles in /tmp/idb/state.lock
 * 2. Unresponsive idb_companion helper processes
 * 3. Safe read-only retry logic
 */
export class IDBRecovery {
  static readonly READ_ONLY_COMMANDS = new Set([
    "ui describe-all",
    "ui describe-point",
    "screenshot",
    "list-apps",
    "describe",
    "list-targets",
    "get",
    "crash list",
    "crash show",
  ])

  private static lastRestart = 0
  private static readonly RESTART_INTERVAL_MS = 60_000

  /**
   * Removes the lockfile if older than minimumAgeSeconds (default 5s).
   * Returns true if a stale lock was removed.
   */
  static clearStaleLock(directory = "/tmp/idb", minimumAgeSeconds = 5): boolean {
    const lockPath = join(directory, "state.lock")
    try {
      if (!existsSync(lockPath)) return false
      const stat = statSync(lockPath)
      const ageSeconds = (Date.now() - stat.mtimeMs) / 1000
      if (ageSeconds >= minimumAgeSeconds) {
        unlinkSync(lockPath)
        return true
      }
    } catch {
      // ignore
    }
    return false
  }

  /**
   * Stops companion processes and cleans up state/lock/socket files for udid.
   * Throttled to at most once per 60 seconds to avoid recovery loops.
   */
  static restartCompanion(udid: string, directory = "/tmp/idb"): boolean {
    const now = Date.now()
    if (now - this.lastRestart < this.RESTART_INTERVAL_MS) return false
    let repaired = false

    try {
      const statePath = join(directory, "state")
      if (existsSync(statePath)) {
        const raw = readFileSync(statePath, "utf8")
        const entries = JSON.parse(raw)
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry.udid === udid && typeof entry.pid === "number") {
              try {
                process.kill(entry.pid, "SIGTERM")
                repaired = true
              } catch { }
            }
          }
        }
      }
    } catch { }

    for (const file of ["state", "state.lock", `${udid}_companion.sock`]) {
      try {
        const p = join(directory, file)
        if (existsSync(p)) {
          unlinkSync(p)
          repaired = true
        }
      } catch { }
    }

    if (repaired) this.lastRestart = now
    return repaired
  }

  static isReadOnly(command: string): boolean {
    return this.READ_ONLY_COMMANDS.has(command)
  }
}

