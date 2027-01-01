import { z } from "zod"

export const Platform = z.enum(["web", "android", "ios"])
export type Platform = z.infer<typeof Platform>

/** Which application a run drives. Replaces the iOS-only bundleID of the Swift agent. */
export const AppTarget = z.discriminatedUnion("platform", [
  z.object({
    platform: z.literal("web"),
    baseUrl: z.string().url(),
    browser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"),
    /** Use an installed browser build, e.g. "chrome" for Google Chrome. */
    channel: z.enum(["chrome", "chrome-beta", "msedge"]).optional(),
    headless: z.boolean().default(true),
    viewport: z.object({ width: z.number().int(), height: z.number().int() }).optional(),
    /** Playwright device descriptor, e.g. "iPhone 13" or "Pixel 7" (viewport, UA, touch). */
    device: z.string().optional(),
    locale: z.string().optional(),
    timezoneId: z.string().optional(),
    /** Extra hosts the app may navigate to ("auth.example.com", "*.example.com"); the base URL host is always allowed. */
    allowedHosts: z.array(z.string()).default([]),
    /** Load cookies/localStorage from this file (e.g. a saved login). */
    storageState: z.string().optional(),
    /** Save cookies/localStorage here when the run ends. */
    saveStorageState: z.string().optional(),
    recordVideo: z.boolean().default(false),
    /** uploadFile may only read files inside this folder. */
    uploadsDir: z.string().optional(),
    /** Page-load timeout for launch/navigate; slow networks and heavy sites need more than Playwright's 30 s. */
    navigationTimeoutMs: z.number().int().min(1000).default(45_000),
  }),
  z.object({
    platform: z.literal("android"),
    packageName: z.string().min(1),
    activity: z.string().optional(),
    apkPath: z.string().optional(),
    serial: z.string().optional().describe("adb device serial or host:port for Wi-Fi ADB"),
    /** ScreenBridge / Relay base URL (e.g. http://127.0.0.1:3210). Optional: preview and Wi-Fi work without it. */
    screenBridgeUrl: z.string().url().optional(),
    screenBridgeToken: z.string().optional(),
    /** Open a browser window showing the live phone with grounding marks. */
    preview: z.boolean().default(false),
    /** Route coordinate taps through ScreenBridge HTTP input when possible. */
    bridgeInput: z.boolean().default(false),
    /** Switch USB→Wi-Fi adb before the run: `auto` (read the phone's address), `host` or `host:port`. */
    wifi: z.string().optional(),
  }),
  z.object({
    platform: z.literal("ios"),
    bundleId: z.string().min(1),
    appPath: z.string().optional(),
    udid: z.string().optional(),
  }),
])
export type AppTarget = z.infer<typeof AppTarget>

export function appIdOf(target: AppTarget): string {
  switch (target.platform) {
    case "web": return new URL(target.baseUrl).origin
    case "android": return target.packageName
    case "ios": return target.bundleId
  }
}

/**
 * Is `url` inside the app under test? The base URL's host is always in scope;
 * `allowed` adds hosts, with "*.example.com" matching any subdomain.
 * Non-http(s) URLs (about:, data:, blob:) are in scope.
 */
export function hostInScope(url: string, baseUrl: string, allowed: string[] = []): boolean {
  let parsed: URL
  try {
    parsed = new URL(url, baseUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true
  const host = parsed.hostname.toLowerCase()
  const base = new URL(baseUrl).hostname.toLowerCase()
  if (host === base) return true
  return allowed.some(pattern => {
    const rule = pattern.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")
    return rule.startsWith("*.") ? host === rule.slice(2) || host.endsWith(rule.slice(1)) : host === rule
  })
}
