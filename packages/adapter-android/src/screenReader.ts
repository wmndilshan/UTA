import { createHash, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { connect as connectSocket, type Socket } from "node:net"
import { fileURLToPath } from "node:url"
import type { AdbClient } from "./AdbClient"

/** Built from device/ScreenReader.java. */
const HELPER = fileURLToPath(new URL("../device/screen-reader.jar", import.meta.url))
const START_TIMEOUT_MS = 10_000
/** How long the screen must be quiet before it is read, and the most to wait for that. */
const QUIET_MS = 250
const MAX_WAIT_MS = 2_500
const MAX_TREE_BYTES = 32 * 1024 * 1024

/**
 * Reads the screen through a small helper that adb runs on the phone for the length of the session.
 * It answers with the same XML as `uiautomator dump`, without that tool's process start and fixed
 * idle wait on every read. Nothing is installed. Android allows one such reader at a time, so close
 * this before running `uiautomator`.
 */
export class ScreenReader {
  private chunks: Buffer[] = []
  private waiting?: { resolve: (xml: string) => void; reject: (error: Error) => void }

  private constructor(private readonly socket: Socket, private readonly release: () => Promise<void>) {
    socket.on("data", chunk => {
      this.chunks.push(chunk)
      this.deliver()
    })
    socket.on("error", error => this.failWaiting(error))
    socket.on("close", () => this.failWaiting(new Error("the screen reader closed the connection")))
  }

  /** Throws when the phone cannot run the helper; the caller then uses uiautomator. */
  static async open(adb: AdbClient): Promise<ScreenReader> {
    const hash = createHash("sha256").update(await readFile(HELPER)).digest("hex").slice(0, 12)
    const jar = `/data/local/tmp/uta-screen-${hash}.jar`
    const present = await adb.shell(["ls", jar]).catch(() => "")
    if (present.trim() !== jar) await adb.raw(["push", HELPER, jar])

    const name = `uta-screen-${randomUUID()}`
    const helper = await adb.startOnDevice(`CLASSPATH=${jar} app_process / dev.uta.ScreenReader ${name}`, "ready", START_TIMEOUT_MS)
    let port = 0
    let socket: Socket | undefined
    const release = async () => {
      helper.kill()
      if (port) await adb.raw(["forward", "--remove", `tcp:${port}`]).catch(() => undefined)
    }
    try {
      port = Number((await adb.raw(["forward", "tcp:0", `localabstract:${name}`])).stdout.toString("utf8").trim())
      socket = connectSocket({ host: "127.0.0.1", port })
      socket.setNoDelay(true)
      const reader = new ScreenReader(socket, release)
      // adb accepts the local side even when nothing listens on the phone, so only a real answer counts.
      await reader.read(0, 0)
      return reader
    } catch (error) {
      socket?.destroy()
      await release()
      throw error
    }
  }

  async read(quietMs = QUIET_MS, maxWaitMs = MAX_WAIT_MS): Promise<string> {
    if (this.waiting) throw new Error("a screen read is already in progress")
    if (this.socket.destroyed) throw new Error("the screen reader is not connected")
    const timer = setTimeout(() => this.socket.destroy(new Error("the screen reader did not answer in time")), maxWaitMs + 5_000)
    try {
      return await new Promise<string>((resolve, reject) => {
        this.waiting = { resolve, reject }
        this.socket.write(`dump ${quietMs} ${maxWaitMs}\n`)
      })
    } finally {
      clearTimeout(timer)
    }
  }

  async close(): Promise<void> {
    this.socket.destroy()
    await this.release()
  }

  private deliver(): void {
    const received = Buffer.concat(this.chunks)
    this.chunks = [received]
    if (received.length < 4) return
    const size = received.readUInt32BE(0)
    if (size > MAX_TREE_BYTES) {
      this.socket.destroy(new Error("the screen reader sent an invalid size"))
      return
    }
    if (received.length < 4 + size) return
    this.chunks = [received.subarray(4 + size)]
    const waiting = this.waiting
    this.waiting = undefined
    waiting?.resolve(received.toString("utf8", 4, 4 + size))
  }

  private failWaiting(error: Error): void {
    const waiting = this.waiting
    this.waiting = undefined
    waiting?.reject(error)
  }
}
