/**
 * Contract oracle: documented status coverage, content-type conformance and
 * RFC 9457 Problem Details recognition.
 */

import type { ApiOperation, CapturedResponse } from '../domain/models.js';

export interface StatusDocumentation {
  documented: boolean;
  matchedKey?: string;
}

export function isStatusDocumented(op: ApiOperation, status: number): StatusDocumentation {
  const keys = [String(status), `${Math.floor(status / 100)}XX`, 'default'];
  for (const key of keys) {
    if (key in op.responses) {
      return { documented: true, matchedKey: key };
    }
  }
  return { documented: false };
}

export function mediaTypesForStatus(op: ApiOperation, status: number): string[] {
  const keys = [String(status), `${Math.floor(status / 100)}XX`, 'default'];
  for (const key of keys) {
    const response = op.responses[key];
    if (response?.content !== undefined) {
      return Object.keys(response.content);
    }
  }
  return [];
}

function normalizeMediaType(contentType: string | undefined): string | undefined {
  if (contentType === undefined) return undefined;
  return contentType.split(';')[0]?.trim().toLowerCase();
}

export interface ContentTypeCheck {
  ok: boolean;
  message: string;
  problemDetailsRecognized: boolean;
}

export function checkContentType(op: ApiOperation, response: CapturedResponse): ContentTypeCheck {
  const actual = normalizeMediaType(response.contentType);
  const documented = mediaTypesForStatus(op, response.status).map((mt) => normalizeMediaType(mt) as string);

  if (documented.length === 0) {
    return { ok: true, message: 'no documented content types for this status', problemDetailsRecognized: false };
  }

  const isProblem = actual === 'application/problem+json';
  if (isProblem && response.status >= 400) {
    // RFC 9457: structured error detail is accepted for error statuses even
    // when the contract documents application/json.
    return {
      ok: true,
      message: 'response uses application/problem+json (RFC 9457 structured error detail)',
      problemDetailsRecognized: true
    };
  }

  if (actual === undefined) {
    return {
      ok: false,
      message: 'response has no content type but the contract documents one',
      problemDetailsRecognized: false
    };
  }
  if (!documented.includes(actual)) {
    return {
      ok: false,
      message: `content type '${actual}' is not documented (documented: ${documented.join(', ')})`,
      problemDetailsRecognized: false
    };
  }
  return { ok: true, message: `content type '${actual}' conforms`, problemDetailsRecognized: isProblem };
}

export interface ProblemDetails {
  recognized: boolean;
  fields?: Record<string, unknown>;
}

/** Recognize RFC 9457 problem+json bodies; never assumed for other errors. */
export function recognizeProblemDetails(response: CapturedResponse): ProblemDetails {
  const contentType = normalizeMediaType(response.contentType);
  if (contentType !== 'application/problem+json') return { recognized: false };
  try {
    const parsed = JSON.parse(response.bodyText ?? '') as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const key of ['type', 'title', 'status', 'detail', 'instance', 'errors']) {
      if (key in parsed) fields[key] = parsed[key];
    }
    return { recognized: true, fields };
  } catch {
    return { recognized: true, fields: { unparsed: (response.bodyText ?? '').slice(0, 100) } };
  }
}

export function responseSchemaForStatus(op: ApiOperation, status: number): { mediaType: string; schema: unknown } | undefined {
  const keys = [String(status), `${Math.floor(status / 100)}XX`, 'default'];
  for (const key of keys) {
    const response = op.responses[key];
    if (response?.content !== undefined) {
      for (const [mediaType, media] of Object.entries(response.content)) {
        if (media?.schema !== undefined) {
          return { mediaType, schema: media.schema };
        }
      }
    }
  }
  return undefined;
}
