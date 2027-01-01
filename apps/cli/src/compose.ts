import { resolve } from "node:path"
import { AdbClient, AndroidDriver, connectWifi, disableWifi } from "@uta/adapter-android"
import { IdbDriver, idbClientForHost } from "@uta/adapter-ios"
import { WebDriver } from "@uta/adapter-web"
import { AppTarget, type ArtifactStore, type DeviceDriver, type Platform } from "@uta/core"
import { PreviewAndroidDriver } from "./androidPreview"

/**
 * Composition root: the only module that knows concrete adapters (≈ iOS
 * AppCompositionRoot). Everything else talks to the DeviceDriver port.
 */
export function createDriver(target: AppTarget, artifacts: ArtifactStore, options: { trace?: boolean } = {}): DeviceDriver {
  switch (target.platform) {
    case "web":
      return new WebDriver(target, artifacts, { trace: options.trace })
    case "android":
      if (target.screenBridgeUrl || target.preview) {
        return new PreviewAndroidDriver(target, artifacts, {
          screenBridgeUrl: target.screenBridgeUrl,
          screenBridgeToken: target.screenBridgeToken,
          preview: target.preview,
          bridgeInput: target.bridgeInput,
          headed: target.preview,
        })
      }
      return new AndroidDriver(target, artifacts)
    case "ios":
      // Live only where idb can run (macOS with `idb` on PATH); anywhere else the driver stays fail-closed.
      return new IdbDriver(target, idbClientForHost(), { udid: target.udid })
  }
}

export interface TargetFlags {
  platform?: string
  url?: string
  channel?: string
  browser?: string
  headed?: boolean
  package?: string
  activity?: string
  apk?: string
  serial?: string
  bundle?: string
  udid?: string
  device?: string
  locale?: string
  timezone?: string
  allowHost?: string[]
  storageState?: string
  saveStorageState?: string
  video?: boolean
  uploadsDir?: string
  screenbridge?: string
  screenbridgeToken?: string
  preview?: boolean
  bridgeInput?: boolean
  /** `true` is the bare `--wifi` flag. */
  wifi?: string | boolean
}

/** Builds an AppTarget from CLI flags, falling back to UTA_* environment variables. */
export function targetFrom(flags: TargetFlags, env: NodeJS.ProcessEnv = process.env): AppTarget {
  const platform = (flags.platform ?? env.UTA_PLATFORM ?? "web") as Platform
  switch (platform) {
    case "web":
      return AppTarget.parse({
        platform,
        baseUrl: flags.url ?? env.UTA_WEB_URL,
        browser: flags.browser ?? "chromium",
        channel: flags.channel ?? env.UTA_WEB_CHANNEL,
        headless: !(flags.headed ?? env.UTA_HEADED === "1"),
        device: flags.device,
        locale: flags.locale,
        timezoneId: flags.timezone,
        allowedHosts: flags.allowHost ?? env.UTA_ALLOWED_HOSTS?.split(",").filter(Boolean) ?? [],
        storageState: flags.storageState ? resolve(flags.storageState) : undefined,
        saveStorageState: flags.saveStorageState ? resolve(flags.saveStorageState) : undefined,
        recordVideo: flags.video ?? false,
        uploadsDir: resolve(flags.uploadsDir ?? env.UTA_UPLOADS_DIR ?? "uploads"),
      })
    case "android": {
      // Preview and Wi-Fi work over plain adb; only HTTP input implies a ScreenBridge server.
      const wantsBridge = flags.bridgeInput ?? env.UTA_BRIDGE_INPUT === "1"
      const screenBridgeUrl =
        flags.screenbridge ??
        env.UTA_SCREENBRIDGE_URL ??
        env.SCREENBRIDGE_URL ??
        (wantsBridge ? "http://127.0.0.1:3210" : undefined)
      const preview =
        flags.preview !== undefined
          ? flags.preview
          : env.UTA_ANDROID_PREVIEW === "1" || Boolean(screenBridgeUrl)
      return AppTarget.parse({
        platform,
        packageName: flags.package ?? env.UTA_ANDROID_PACKAGE,
        activity: flags.activity ?? env.UTA_ANDROID_ACTIVITY,
        apkPath: flags.apk ? resolve(flags.apk) : undefined,
        serial: flags.serial ?? env.ANDROID_SERIAL,
        screenBridgeUrl: screenBridgeUrl || undefined,
        screenBridgeToken: flags.screenbridgeToken ?? env.UTA_SCREENBRIDGE_TOKEN ?? env.ADB_CONTROL_TOKEN,
        preview,
        // Bridge HTTP input is opt-in: adb-remote expects pixel coords; prefer local adb by default.
        bridgeInput:
          flags.bridgeInput !== undefined
            ? flags.bridgeInput
            : env.UTA_BRIDGE_INPUT === "1",
        wifi: (flags.wifi === true ? "auto" : flags.wifi) || env.UTA_ANDROID_WIFI || undefined,
      })
    }
    case "ios":
      return AppTarget.parse({ platform, bundleId: flags.bundle ?? env.UTA_IOS_BUNDLE, udid: flags.udid })
    default:
      throw new Error(`unknown platform ${platform} (web, android, ios)`)
  }
}

export async function listAndroidDevices() {
  return AdbClient.devices()
}

export const switchToWifi = (serial?: string, address?: string) => connectWifi({ serial, address })
export const switchToUsb = (serial: string) => disableWifi(serial)
