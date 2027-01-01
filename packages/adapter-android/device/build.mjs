// Rebuilds screen-reader.jar from ScreenReader.java. Needs a JDK and the Android SDK (ANDROID_HOME).
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const sdk = process.env.ANDROID_HOME
if (!sdk) throw new Error("set ANDROID_HOME to the Android SDK folder")
const newest = folder => join(sdk, folder, readdirSync(join(sdk, folder)).filter(name => /^(android-)?\d+(\.\d+)*$/.test(name))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1))
const here = fileURLToPath(new URL(".", import.meta.url))
const android = join(newest("platforms"), "android.jar")
const out = mkdtempSync(join(tmpdir(), "uta-screen-reader-"))
try {
  execFileSync("javac", ["--release", "8", "-Xlint:-options", "-cp", android, "-d", out, join(here, "ScreenReader.java")], { stdio: "inherit" })
  const classes = readdirSync(join(out, "dev", "uta")).map(name => join(out, "dev", "uta", name))
  execFileSync("java", ["-cp", join(newest("build-tools"), "lib", "d8.jar"), "com.android.tools.r8.D8", "--release", "--min-api", "24", "--lib", android, "--output", join(here, "screen-reader.jar"), ...classes], { stdio: "inherit" })
} finally {
  rmSync(out, { recursive: true, force: true })
}
