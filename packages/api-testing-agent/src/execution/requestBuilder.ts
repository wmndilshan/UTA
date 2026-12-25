/**
 * Request builder: turns a PlannedRequest into a concrete HTTP request
 * (URL with substituted path parameters, query string, serialized body).
 */

import type { PlannedRequest } from '../domain/models.js';
import { ApiAgentError } from '../domain/errors.js';

export interface BuiltRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string | FormData;
}

export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
}

export function substitutePathParams(path: string, pathParams: Record<string, string>): string {
  let missing: string | undefined;
  const substituted = path.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
    const value = pathParams[name];
    if (value === undefined) {
      missing = name;
      return `{${name}}`;
    }
    return encodeURIComponent(String(value));
  });
  if (missing !== undefined) {
    throw new ApiAgentError('EXECUTION_ERROR', `Missing value for path parameter '${missing}'`, { path });
  }
  return substituted;
}

export function serializeQuery(query: Record<string, string | number | boolean | undefined> | undefined): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
      }
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join('&');
}

export function buildBody(
  body: unknown,
  contentType: string | undefined
): { body?: string | FormData; contentType?: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  if (body === undefined || body === null) {
    return { headers };
  }
  if (typeof body === 'string') {
    const type = contentType ?? 'application/json';
    headers['content-type'] = type;
    return { body, contentType: type, headers };
  }

  const type = contentType ?? 'application/json';
  if (/^application\/(.*\+)?json$/i.test(type)) {
    headers['content-type'] = type;
    return { body: JSON.stringify(body), contentType: type, headers };
  }
  if (type === 'application/x-www-form-urlencoded') {
    headers['content-type'] = type;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      params.set(key, typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value));
    }
    return { body: params.toString(), contentType: type, headers };
  }
  if (/^multipart\/form-data/i.test(type)) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const fileLike = value as { filename?: string; content?: string };
        if (typeof fileLike.content === 'string') {
          form.append(key, new Blob([fileLike.content]), fileLike.filename ?? `${key}.bin`);
          continue;
        }
      }
      form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    // fetch sets the multipart boundary itself; do not pin content-type here.
    return { body: form, contentType: type, headers };
  }
  headers['content-type'] = type;
  return { body: String(body), contentType: type, headers };
}

export function buildRequest(baseUrl: string, planned: PlannedRequest): BuiltRequest {
  const path = substitutePathParams(planned.path, planned.pathParams ?? {});
  let url = joinUrl(baseUrl, path);
  const queryString = serializeQuery(planned.query);
  if (queryString.length > 0) url += `?${queryString}`;

  const { body, headers: bodyHeaders } = buildBody(planned.body, planned.contentType);
  const headers: Record<string, string> = { ...bodyHeaders, ...(planned.headers ?? {}) };
  return {
    method: planned.method,
    url,
    headers,
    body
  };
}
