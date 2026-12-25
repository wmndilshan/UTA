/**
 * Rate limiter: token-bucket style minimum interval enforcement.
 * Deterministic FIFO ordering; requestsPerSecond <= 0 disables limiting.
 */

export class RateLimiter {
  private readonly minIntervalMs: number;
  private nextAvailableAt = 0;

  constructor(requestsPerSecond: number) {
    this.minIntervalMs = requestsPerSecond > 0 ? Math.ceil(1000 / requestsPerSecond) : 0;
  }

  async acquire(): Promise<void> {
    if (this.minIntervalMs === 0) return;
    const now = Date.now();
    const scheduled = Math.max(now, this.nextAvailableAt);
    this.nextAvailableAt = scheduled + this.minIntervalMs;
    const waitMs = scheduled - now;
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
  }
}
