/**
 * Execution scheduling: retry loop (deterministic jitter), rate-limited
 * dispatch and bounded concurrency.
 */

import type { HttpClient, HttpExecOptions, HttpOutcome } from './httpClient.js';
import type { RateLimiter } from './rateLimiter.js';
import { DEFAULT_RETRY_POLICY, jitter, shouldRetry, type RetryPolicyConfig } from './retryPolicy.js';
import type { Rng } from '../generation/rng.js';

export interface SendContext {
  method: string;
  hasIdempotencyKey?: boolean;
  rng: Rng;
  onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void;
}

export interface SendResult {
  outcome: HttpOutcome;
  retries: number;
}

export async function sendWithRetry(
  http: HttpClient,
  rateLimiter: RateLimiter,
  spec: { method: string; url: string; headers?: Record<string, string>; body?: string | FormData },
  opts: HttpExecOptions,
  ctx: SendContext,
  retryConfig: RetryPolicyConfig = DEFAULT_RETRY_POLICY
): Promise<SendResult> {
  let attempt = 0;
  let retries = 0;
  while (true) {
    await rateLimiter.acquire();
    const outcome = await http.request(spec, opts);
    const status = outcome.ok ? outcome.result.status : undefined;
    const failure = outcome.ok ? undefined : outcome.failure;
    const retryAfterHeader = outcome.ok ? outcome.result.headers['retry-after'] : undefined;
    const decision = shouldRetry(
      {
        method: ctx.method,
        attempt,
        status,
        failure,
        retryAfterHeader,
        hasIdempotencyKey: ctx.hasIdempotencyKey ?? false
      },
      retryConfig
    );
    if (!decision.retry) {
      return { outcome, retries };
    }
    attempt += 1;
    retries += 1;
    ctx.onRetry?.({ attempt, delayMs: decision.delayMs, reason: decision.reason });
    const delay = jitter(decision.delayMs, 0.2, () => ctx.rng.next());
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  }
}

/** Bounded-concurrency task pool preserving result order. */
export class ConcurrencyPool {
  constructor(private readonly max: number) {}

  async run<T>(tasks: Array<() => Promise<T>>): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    const workerCount = Math.max(1, Math.min(this.max, tasks.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= tasks.length) break;
        results[index] = await (tasks[index] as () => Promise<T>)();
      }
    });
    await Promise.all(workers);
    return results;
  }
}
