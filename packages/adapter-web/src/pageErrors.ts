/**
 * Classify browser pageerrors so transient noise does not fail `noCrash`.
 * Real uncaught exceptions still land in signals.crashes.
 */
const TRANSIENT_PAGEERROR = /failed to fetch|networkerror|load failed|loading chunk|chunkloaderror|resizeobserver loop|script error\.?$|net::err_|abort(ed)?|the operation was aborted|importing a module script failed/i

export type PageErrorKind = "transient" | "fatal"

export function classifyPageError(message: string): PageErrorKind {
  return TRANSIENT_PAGEERROR.test(message.trim()) ? "transient" : "fatal"
}

/** Format for signals.consoleErrors (transient) or signals.crashes (fatal). */
export function formatPageError(message: string): { bucket: "consoleErrors" | "crashes"; line: string } {
  const line = `pageerror: ${message}`.slice(0, 1000)
  return classifyPageError(message) === "transient"
    ? { bucket: "consoleErrors", line }
    : { bucket: "crashes", line }
}
