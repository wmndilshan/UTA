/**
 * Specification loading: local files, authorized URLs, inline objects.
 * YAML and JSON are both supported. External reference documents are loaded
 * through a caching DocumentStore so relative file references and same-origin
 * URL references work.
 */

import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { SpecInvalidError } from '../domain/errors.js';

const MAX_LOCAL_SPEC_BYTES = 10 * 1024 * 1024;
const MAX_REMOTE_SPEC_BYTES = 5 * 1024 * 1024;
const REMOTE_TIMEOUT_MS = 20_000;

export interface LoadedSource {
  doc: unknown;
  kind: 'file' | 'url' | 'inline';
  location: string;
  /** Directory for resolving relative external file references. */
  baseDir?: string;
  /** Origin (scheme://host:port) for restricting remote external references. */
  originUrl?: string;
}

export function parseSpecText(text: string, hint: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new SpecInvalidError(`Specification ${hint} is empty`);
  }
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch (err) {
      throw new SpecInvalidError(`Invalid JSON in ${hint}: ${(err as Error).message}`);
    }
  }
  try {
    return parseYaml(trimmed) as unknown;
  } catch (err) {
    throw new SpecInvalidError(`Invalid YAML in ${hint}: ${(err as Error).message}`);
  }
}

async function loadRemoteSpec(url: string): Promise<LoadedSource> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SpecInvalidError(`Invalid specification URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SpecInvalidError(`Unsupported specification URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new SpecInvalidError('Specification URLs with embedded credentials are rejected');
  }
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      redirect: 'follow',
      headers: { accept: 'application/json, application/yaml, text/yaml, text/plain, */*' }
    });
  } catch (err) {
    throw new SpecInvalidError(`Could not fetch specification from ${url}: ${(err as Error).message}`);
  }
  if (!res.ok) {
    throw new SpecInvalidError(`Specification URL ${url} returned HTTP ${res.status}`);
  }
  const declaredLength = Number(res.headers.get('content-length') ?? '0');
  if (declaredLength > MAX_REMOTE_SPEC_BYTES) {
    throw new SpecInvalidError(`Specification at ${url} exceeds ${MAX_REMOTE_SPEC_BYTES} bytes`);
  }
  const text = await res.text();
  if (text.length > MAX_REMOTE_SPEC_BYTES) {
    throw new SpecInvalidError(`Specification at ${url} exceeds ${MAX_REMOTE_SPEC_BYTES} bytes`);
  }
  return {
    doc: parseSpecText(text, url),
    kind: 'url',
    location: url,
    originUrl: `${parsed.protocol}//${parsed.host}`
  };
}

export async function loadSpecSource(source: string): Promise<LoadedSource> {
  if (/^https?:\/\//i.test(source)) {
    return loadRemoteSpec(source);
  }
  const abs = isAbsolute(source) ? source : resolve(process.cwd(), source);
  let size: number;
  try {
    size = (await stat(abs)).size;
  } catch {
    throw new SpecInvalidError(`Specification file not found: ${abs}`);
  }
  if (size > MAX_LOCAL_SPEC_BYTES) {
    throw new SpecInvalidError(`Specification file ${abs} exceeds ${MAX_LOCAL_SPEC_BYTES} bytes`);
  }
  const text = await readFile(abs, 'utf8');
  return { doc: parseSpecText(text, abs), kind: 'file', location: abs, baseDir: dirname(abs) };
}

/**
 * Caching store for externally referenced documents. Only relative file
 * references (against a file-loaded root) and same-origin URL references
 * (against a URL-loaded root) are permitted.
 */
export class DocumentStore {
  private readonly cache = new Map<string, { doc: unknown; baseDir?: string; originUrl?: string }>();

  constructor(private readonly root: LoadedSource) {
    this.cache.set(normalizeKey(root.kind, root.location), {
      doc: root.doc,
      baseDir: root.baseDir,
      originUrl: root.originUrl
    });
  }

  get rootKey(): string {
    return normalizeKey(this.root.kind, this.root.location);
  }

  rootDocument(): unknown {
    return this.root.doc;
  }

  async loadDocument(documentRef: string): Promise<{ key: string; doc: unknown; baseDir?: string; originUrl?: string }> {
    if (this.root.kind === 'url' && this.root.originUrl) {
      const target = new URL(documentRef, this.root.location);
      if (`${target.protocol}//${target.host}` !== this.root.originUrl) {
        throw new SpecInvalidError(
          `Cross-origin external reference rejected: ${documentRef} (root origin ${this.root.originUrl})`
        );
      }
      const key = normalizeKey('url', target.toString());
      const cached = this.cache.get(key);
      if (cached) return { key, ...cached };
      const loaded = await loadRemoteSpec(target.toString());
      this.cache.set(key, { doc: loaded.doc, baseDir: loaded.baseDir, originUrl: loaded.originUrl });
      return { key, doc: loaded.doc, baseDir: loaded.baseDir, originUrl: loaded.originUrl };
    }
    const abs = isAbsolute(documentRef) ? documentRef : resolve(this.root.baseDir ?? process.cwd(), documentRef);
    const key = normalizeKey('file', abs);
    const cached = this.cache.get(key);
    if (cached) return { key, ...cached };
    const text = await readFile(abs, 'utf8');
    const doc = parseSpecText(text, abs);
    this.cache.set(key, { doc, baseDir: dirname(abs) });
    return { key, doc, baseDir: dirname(abs) };
  }
}

function normalizeKey(kind: string, location: string): string {
  return `${kind}:${location}`;
}
