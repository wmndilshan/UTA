/** True when Playwright failed because navigation destroyed the execution context. */
export function isNavigationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|most likely because of a navigation|frame was detached|Target page, context or browser has been closed/i.test(message)
}
