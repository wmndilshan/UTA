/**
 * Phase 16: classify ADB / device failures separately from application defects.
 */
export type AdbFailureKind =
  | "device_disconnected"
  | "device_unauthorized"
  | "adb_missing"
  | "command_timeout"
  | "unsupported_action"
  | "app_not_installed"
  | "permission_denied"
  | "ui_hierarchy_unavailable"
  | "screenshot_failure"
  | "input_injection_failure"
  | "driver_error"

export function classifyAdbError(message: string): AdbFailureKind {
  const m = message.toLowerCase()
  if (/cannot find|enoent|spawn adb|adb.*not found|no such file.*adb/.test(m)) return "adb_missing"
  if (/unauthorized/.test(m)) return "device_unauthorized"
  if (/device .* not connected|no devices|device offline|not found|dropped off adb|wait-for-device|device '(.*)' not found/.test(m)) {
    return "device_disconnected"
  }
  if (/timed? ?out|etimedout/.test(m)) return "command_timeout"
  if (/permission|securityexception|denied/.test(m)) return "permission_denied"
  if (/not installed|unknown package|package .* does not exist/.test(m)) return "app_not_installed"
  if (/uiautomator|hierarchy|did not return a hierarchy/.test(m)) return "ui_hierarchy_unavailable"
  if (/screencap|screenshot/.test(m)) return "screenshot_failure"
  if (/input (tap|text|swipe|keyevent)/.test(m)) return "input_injection_failure"
  if (/unsupported/.test(m)) return "unsupported_action"
  return "driver_error"
}

export function isDeviceEnvironmentFailure(kind: AdbFailureKind): boolean {
  return [
    "device_disconnected",
    "device_unauthorized",
    "adb_missing",
    "command_timeout",
    "permission_denied",
    "ui_hierarchy_unavailable",
    "screenshot_failure",
    "input_injection_failure",
    "driver_error",
  ].includes(kind)
}
