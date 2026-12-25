/**
 * Retry policy following RFC 9110 semantics.
 *
 * - Idempotent methods (GET, HEAD, OPTIONS, PUT, DELETE) may be retried on
 *   retryable statuses and transport failures.
 * - POST is retried ONLY when a verified idempotency mechanism is configured
 *   (idempotency key present).
 * - 401/403, malformed responses and TLS failures are never retried blindly.
 */

import type { HttpFailure } from './httpClient.js';

export const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
  reason: string;
}

export interface RetryContext {
  method: string;
  attempt: number; // 0-based
  status?: number;
  failure?: HttpFailure;
  retryAfterHeader?: string;
  hasIdempotencyKey: boolean;
}

export interface RetryPolicyConfig {
  maxRetries: number;
  initialDelayMs: number;
  backoffMultiplier: number;
  maxDelayMs: number;
  respectRetryAfter: boolean;
}

export const DEFAULT_RETRY_POLICY: RetryPolicyConfig = {
  maxRetries: 2,
  initialDelayMs: 200,
  backoffMultiplier: 2,
  maxDelayMs: 5000,
  respectRetryAfter: true
};

export function shouldRetry(ctx: RetryContext, config: RetryPolicyConfig = DEFAULT_RETRY_POLICY): RetryDecision {
  const never = (reason: string): RetryDecision => ({ retry: false, delayMs: 0, reason });

  if (ctx.attempt >= config.maxRetries) {
    return never(`retry budget exhausted after ${ctx.attempt} attempt(s)`);
  }

  const method = ctx.method.toUpperCase();
  const methodRetryable = IDEMPOTENT_METHODS.has(method) || (method === 'POST' && ctx.hasIdempotencyKey);
  if (!methodRetryable) {
    return never(`method ${method} is not safely retryable without an idempotency mechanism`);
  }

  let retryable = false;
  let reason = '';
  if (ctx.failure !== undefined) {
    switch (ctx.failure.kind) {
      case 'timeout':
      case 'network-failure':
      case 'dns-failure':
        retryable = true;
        reason = `transport failure (${ctx.failure.kind})`;
        break;
      case 'tls-failure':
      case 'aborted':
      case 'response-too-large':
      case 'blocked-redirect':
        return never(`failure kind ${ctx.failure.kind} is not retryable`);
    }
  } else if (ctx.status !== undefined) {
    if (RETRYABLE_STATUSES.has(ctx.status)) {
      retryable = true;
      reason = `retryable status ${ctx.status}`;
    } else {
      return never(`status ${ctx.status} is not retryable`);
    }
  }

  if (!retryable) return never('not retryable');

  let delayMs = Math.min(
    config.initialDelayMs * Math.pow(config.backoffMultiplier, ctx.attempt),
    config.maxDelayMs
  );

  if (config.respectRetryAfter && ctx.retryAfterHeader !== undefined) {
    const parsed = parseRetryAfter(ctx.retryAfterHeader);
    if (parsed !== undefined) {
      delayMs = Math.min(Math.max(parsed, 0), 30_000);
    }
  }

  return { retry: true, delayMs, reason };
}

export function parseRetryAfter(header: string): number | undefined {
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const asDate = Date.parse(trimmed);
  if (!Number.isNaN(asDate)) return Math.max(0, asDate - Date.now());
  return undefined;
}

/** Deterministic bounded jitter (seeded so runs stay reproducible). */
export function jitter(delayMs: number, factor: number, random: () => number): number {
  if (factor <= 0) return delayMs;
  const spread = delayMs * factor;
  return Math.max(0, Math.round(delayMs - spread / 2 + random() * spread));
}
