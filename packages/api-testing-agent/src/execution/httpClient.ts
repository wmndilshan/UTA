/**
 * HTTP client built on the global fetch (undici) transport.
 *
 * Features: per-request timeout, cancellation, response size limits, guarded
 * manual redirects (RFC 9110 semantics), transport error classification
 * (network / DNS / TLS / timeout / abort), and a request instrumentation hook
 * used for budget accounting (covers auth token fetches and redirect hops).
 */

import type { NetworkGuard } from './networkGuard.js';

export type HttpFailureKind =
  | 'network-failure'
  | 'dns-failure'
  | 'tls-failure'
  | 'timeout'
  | 'aborted'
  | 'response-too-large'
  | 'blocked-redirect'
  | 'budget-exhausted';

export interface HttpFailure {
  kind: HttpFailureKind;
  code: string;
  message: string;
}

export interface HttpResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText?: string;
  bytes: number;
  elapsedMs: number;
  finalUrl: string;
  redirects: string[];
  attempts: number;
}

export interface HttpExecOptions {
  timeoutMs: number;
  maxResponseBytes: number;
  redirectPolicy: 'manual-same-origin' | 'follow' | 'error';
  maxRedirectHops: number;
  signal?: AbortSignal;
  /** Reserve one network request before sending, including each redirect hop. */
  admitRequest?: () => boolean;
  /** Called for every actual network round trip (budget accounting). */
  onRequest?: (info: { url: string; method: string }) => void;
}

export type HttpOutcome = { ok: true; result: HttpResult } | { ok: false; failure: HttpFailure };

const REDIRECTABLE = new Set([301, 302, 303, 307, 308]);

export class HttpClient {
  constructor(private readonly guard: NetworkGuard) {}

  async request(
    spec: { method: string; url: string; headers?: Record<string, string>; body?: string | FormData },
    opts: HttpExecOptions
  ): Promise<HttpOutcome> {
    const startedAt = Date.now();
    let currentUrl = spec.url;
    let method = spec.method.toUpperCase();
    let body = spec.body;
    const redirects: string[] = [];
    let attempts = 0;

    try {
      await this.guard.checkUrl(currentUrl);
    } catch (err) {
      return { ok: false, failure: { kind: 'blocked-redirect', code: 'NETWORK_POLICY', message: (err as Error).message } };
    }

    while (true) {
      if (opts.admitRequest && !opts.admitRequest()) {
        return { ok: false, failure: { kind: 'budget-exhausted', code: 'BUDGET', message: 'Request budget exhausted' } };
      }
      attempts += 1;
      opts.onRequest?.({ url: currentUrl, method });

      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(() => timeoutController.abort(), opts.timeoutMs);
      const onOuterAbort = () => timeoutController.abort();
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

      let response: Response | undefined;
      try {
        response = await fetch(currentUrl, {
          method,
          headers: spec.headers ?? {},
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          redirect: 'manual',
          signal: timeoutController.signal
        });
      } catch (err) {
        clearTimeout(timeoutTimer);
        opts.signal?.removeEventListener('abort', onOuterAbort);
        const failure = classifyTransportError(err, opts.signal);
        return { ok: false, failure };
      }
      clearTimeout(timeoutTimer);
      opts.signal?.removeEventListener('abort', onOuterAbort);

      // Redirect handling (manual policies).
      if (REDIRECTABLE.has(response.status)) {
        const location = response.headers.get('location');
        if (opts.redirectPolicy === 'error') {
          return finish(response, currentUrl, redirects, attempts, startedAt, method, opts);
        }
        if (location === null) {
          return finish(response, currentUrl, redirects, attempts, startedAt, method, opts);
        }
        if (redirects.length >= opts.maxRedirectHops) {
          await drain(response);
          return {
            ok: false,
            failure: {
              kind: 'blocked-redirect',
              code: 'MAX_REDIRECT_HOPS',
              message: `Exceeded ${opts.maxRedirectHops} redirect hops at ${currentUrl}`
            }
          };
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          await drain(response);
          return { ok: false, failure: { kind: 'blocked-redirect', code: 'INVALID_LOCATION', message: `Invalid redirect Location '${location}'` } };
        }
        try {
          await this.guard.checkUrl(nextUrl.toString(), { forRedirect: true });
          if (nextUrl.origin !== new URL(currentUrl).origin) {
            // Manual fetch must never forward the previous origin's credentials.
            if (opts.redirectPolicy !== 'follow' || body !== undefined) {
              throw new Error('Redirect would cross the request origin');
            }
            spec = { ...spec, headers: {} };
          }
        } catch (err) {
          await drain(response);
          return { ok: false, failure: { kind: 'blocked-redirect', code: 'REDIRECT_POLICY', message: (err as Error).message } };
        }
        await drain(response);
        redirects.push(nextUrl.toString());
        currentUrl = nextUrl.toString();
        // RFC 9110: 307/308 preserve the method; 301/302/303 switch to GET.
        if (response.status === 307 || response.status === 308) {
          // keep method and body
        } else if (method !== 'GET' && method !== 'HEAD') {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      return finish(response, currentUrl, redirects, attempts, startedAt, method, opts);
    }
  }
}

async function finish(
  response: Response,
  finalUrl: string,
  redirects: string[],
  attempts: number,
  startedAt: number,
  _method: string,
  opts?: HttpExecOptions
): Promise<HttpOutcome> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });

  const noBody = response.type === 'opaqueredirect' || response.status === 204 || response.status === 304;
  let bodyText: string | undefined;
  let bytes = 0;

  if (!noBody && response.body !== null) {
    const declaredLength = Number(response.headers.get('content-length') ?? '0');
    if (declaredLength > (opts?.maxResponseBytes ?? Number.POSITIVE_INFINITY)) {
      return {
        ok: false,
        failure: {
          kind: 'response-too-large',
          code: 'CONTENT_LENGTH_EXCEEDED',
          message: `Response content-length ${declaredLength} exceeds the configured limit`
        }
      };
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const limit = opts?.maxResponseBytes ?? Number.POSITIVE_INFINITY;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > limit) {
            await reader.cancel().catch(() => undefined);
            return {
              ok: false,
              failure: {
                kind: 'response-too-large',
                code: 'BODY_EXCEEDS_LIMIT',
                message: `Response body exceeds ${limit} bytes`
              }
            };
          }
          chunks.push(value);
        }
      }
    } catch (err) {
      return { ok: false, failure: { kind: 'network-failure', code: 'READ_ERROR', message: (err as Error).message } };
    }
    bytes = total;
    bodyText = new TextDecoder().decode(concatChunks(chunks, total));
  }

  return {
    ok: true,
    result: {
      status: response.status,
      statusText: response.statusText,
      headers,
      bodyText,
      bytes,
      elapsedMs: Date.now() - startedAt,
      finalUrl,
      redirects,
      attempts
    }
  };
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Drain discarded redirect responses so keep-alive connections stay healthy. */
async function drain(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Draining is best effort.
  }
}

export function classifyTransportError(err: unknown, outerSignal?: AbortSignal): HttpFailure {
  const error = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = error?.cause?.code ?? '';
  const message = error?.message ?? String(err);

  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    if (outerSignal?.aborted) {
      return { kind: 'aborted', code: 'ABORTED', message: 'Request aborted by the caller' };
    }
    return { kind: 'timeout', code: 'TIMEOUT', message: `Request timed out: ${message}` };
  }
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(code)) {
    return { kind: 'dns-failure', code: code || 'DNS', message: `DNS resolution failed: ${message}` };
  }
  if (code.includes('CERT') || code.includes('TLS') || code.includes('SSL') || message.includes('certificate') || message.includes('TLS')) {
    return { kind: 'tls-failure', code: code || 'TLS', message: `TLS failure: ${message}` };
  }
  return { kind: 'network-failure', code: code || 'NETWORK', message: `Network failure: ${message}` };
}
