/**
 * Bounded ADB transport recovery (mirrors iOS IDBRecovery budgets).
 * Offline / device-not-found flakes get a throttled kill-server → start-server → wait-for-device ladder.
 */
export class AdbRecovery {
  private static lastRestart = 0
  static readonly RESTART_INTERVAL_MS = 60_000

  static isTransportError(message: string): boolean {
    return /device '.*' not found|device offline|no devices|cannot connect to daemon|daemon not running|error: closed/i.test(message)
  }

  /** True when enough time has passed since the last restart attempt. */
  static mayRestart(now = Date.now()): boolean {
    return now - this.lastRestart >= this.RESTART_INTERVAL_MS
  }

  static markRestarted(now = Date.now()): void {
    this.lastRestart = now
  }

  /** Test helper: reset throttle clock. */
  static resetForTests(): void {
    this.lastRestart = 0
  }
}
