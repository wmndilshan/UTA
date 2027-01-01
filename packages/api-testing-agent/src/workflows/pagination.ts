/**
 * Pagination walker: pages through offset-, page- and cursor-style listings
 * (bounded), collecting items to detect duplicate records and completeness
 * against resources created by the run.
 */

import type { ApiOperation, PaginationSpec } from '../domain/models.js';

export interface PaginationSendResult {
  status: number;
  body?: unknown;
}

export interface PaginationWalkArgs {
  operation: ApiOperation;
  spec: PaginationSpec;
  sendQuery: (query: Record<string, string | number | boolean | undefined>) => Promise<PaginationSendResult>;
  expectedIds: string[];
  maxPages: number;
}

export interface PaginationWalkOutcome {
  completed: boolean;
  pages: number;
  items: unknown[];
  duplicateIds: string[];
  missingExpectedIds: string[];
  idField?: string;
  abortedReason?: string;
  requestCount: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

export function extractItems(body: unknown, itemsField?: string): unknown[] | undefined {
  if (itemsField !== undefined) {
    const value = asRecord(body)?.[itemsField];
    return Array.isArray(value) ? value : undefined;
  }
  if (Array.isArray(body)) return body;
  const record = asRecord(body);
  if (record === undefined) return undefined;
  for (const key of ['items', 'data', 'results', 'records']) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return undefined;
}

function findIdField(item: unknown): string | undefined {
  const record = asRecord(item);
  if (record === undefined) return undefined;
  if ('id' in record) return 'id';
  for (const key of Object.keys(record)) {
    if (/(^|_)id$/i.test(key)) return key;
  }
  return undefined;
}

function findIdInItem(item: unknown, idField?: string): string | undefined {
  const record = asRecord(item);
  if (record === undefined) return undefined;
  const field = idField ?? findIdField(item);
  if (field === undefined) return undefined;
  const value = record[field];
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return undefined;
}

export async function walkPagination(args: PaginationWalkArgs): Promise<PaginationWalkOutcome> {
  const { spec, operation } = args;
  const items: unknown[] = [];
  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  let pages = 0;
  let requestCount = 0;
  let idField: string | undefined;
  let completed = false;
  let abortedReason: string | undefined;

  const limitParam = spec.limitParam ?? 'limit';
  const limitSchema = operation.parameters.find((p) => p.name === limitParam && p.in === 'query')?.schema;
  // Pagination testing wants MULTIPLE pages: use a deliberately small page
  // size (bounded by the documented constraints) instead of the default.
  let limit = 2;
  if (limitSchema !== undefined) {
    const maximum = limitSchema['maximum'] !== undefined ? Number(limitSchema['maximum']) : undefined;
    const minimum = limitSchema['minimum'] !== undefined ? Number(limitSchema['minimum']) : undefined;
    limit = Math.min(maximum ?? 2, 2);
    if (minimum !== undefined && minimum > limit) limit = minimum;
  }

  const collect = (body: unknown): { itemsFound: unknown[] | undefined; nextCursor?: unknown } => {
    const pageItems = extractItems(body, spec.itemsField);
    if (pageItems !== undefined && pageItems.length > 0 && idField === undefined) {
      idField = findIdField(pageItems[0]);
    }
    if (pageItems !== undefined) {
      for (const item of pageItems) {
        items.push(item);
        const id = findIdInItem(item, idField);
        if (id !== undefined) {
          if (seenIds.has(id)) duplicateIds.push(id);
          seenIds.add(id);
        }
      }
    }
    const record = asRecord(body);
    const nextCursor = record?.[spec.nextCursorField ?? 'nextCursor'];
    return { itemsFound: pageItems, nextCursor };
  };

  if (spec.style === 'offset' || spec.style === 'page') {
    const offsetParam = spec.offsetParam ?? 'offset';
    const pageParam = spec.pageParam ?? 'page';
    let position = spec.style === 'offset' ? 0 : 1;
    while (pages < args.maxPages) {
      const query: Record<string, string | number | boolean | undefined> = spec.style === 'offset'
        ? { [limitParam]: limit, [offsetParam]: position }
        : { [limitParam]: limit, [pageParam]: position };
      const result = await args.sendQuery(query);
      requestCount += 1;
      if (result.status !== 200) {
        abortedReason = `listing returned status ${result.status} while paging`;
        break;
      }
      const { itemsFound, nextCursor } = collect(result.body);
      pages += 1;
      if (nextCursor !== undefined && nextCursor !== null && spec.style === 'page') {
        // Cursor token embedded in a page-style response.
        position = 0;
        break;
      }
      const count = itemsFound?.length ?? 0;
      if (count === 0 || count < limit) {
        completed = true;
        break;
      }
      position = spec.style === 'offset' ? position + count : position + 1;
    }
    if (pages >= args.maxPages && !completed) {
      abortedReason = `page budget (${args.maxPages}) reached before the listing ended`;
    }
  } else {
    // Cursor style.
    let cursor: string | undefined;
    while (pages < args.maxPages) {
      const query: Record<string, string | number | boolean | undefined> = { [limitParam]: limit };
      if (cursor !== undefined) query[spec.cursorParam ?? 'cursor'] = cursor;
      const result = await args.sendQuery(query);
      requestCount += 1;
      if (result.status !== 200) {
        abortedReason = `listing returned status ${result.status} while paging`;
        break;
      }
      const { itemsFound, nextCursor } = collect(result.body);
      pages += 1;
      const count = itemsFound?.length ?? 0;
      if (nextCursor === undefined || nextCursor === null || String(nextCursor).length === 0) {
        completed = true;
        break;
      }
      if (count === 0) {
        // Empty page with a non-null cursor: suspicious but bounded; stop.
        completed = false;
        abortedReason = 'empty page with a non-null next cursor';
        break;
      }
      cursor = String(nextCursor);
    }
    if (pages >= args.maxPages && !completed) {
      abortedReason = `page budget (${args.maxPages}) reached before the listing ended`;
    }
  }

  const missingExpectedIds =
    completed && args.expectedIds.length > 0 && idField !== undefined
      ? args.expectedIds.filter((id) => !seenIds.has(id))
      : [];

  return {
    completed,
    pages,
    items,
    duplicateIds,
    missingExpectedIds,
    idField,
    abortedReason,
    requestCount
  };
}
