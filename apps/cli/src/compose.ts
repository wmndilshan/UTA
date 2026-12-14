import { resolve } from "node:path"
import { AdbClient, AndroidDriver } from "@uta/adapter-android"
import { IdbDriver } from "@uta/adapter-ios"
import { WebDriver } from "@uta/adapter-web"
import { AppTarget, type ArtifactStore, type DeviceDriver, type Platform } from "@uta/core"

/**
 * Composition root: the only module that knows concrete adapters (≈ iOS
 * AppCompositionRoot). Everything else talks to the DeviceDriver port.
 */
export function createDriver(target: AppTarget, artifacts: ArtifactStore, options: { trace?: boolean } = {}): DeviceDriver {
  switch (target.platform) {
    case "web": return new WebDriver(target, artifacts, { trace: options.trace })
    case "android": return new AndroidDriver(target, artifacts)
    case "ios": return new IdbDriver(target)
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
    case "android":
      return AppTarget.parse({
        platform,
        packageName: flags.package ?? env.UTA_ANDROID_PACKAGE,
        activity: flags.activity ?? env.UTA_ANDROID_ACTIVITY,
        apkPath: flags.apk ? resolve(flags.apk) : undefined,
        serial: flags.serial ?? env.ANDROID_SERIAL,
      })
    case "ios":
      return AppTarget.parse({ platform, bundleId: flags.bundle ?? env.UTA_IOS_BUNDLE, udid: flags.udid })
    default:
      throw new Error(`unknown platform ${platform} (web, android, ios)`)
  }
}

export async function listAndroidDevices() {
  return AdbClient.devices()
}
