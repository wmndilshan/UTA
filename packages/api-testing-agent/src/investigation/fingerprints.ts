/**
 * Stable defect fingerprints: same semantic defect -> same fingerprint,
 * different defects on the same endpoint -> different fingerprints.
 * The fingerprint covers category + operation + semantic subject, never the
 * concrete mutated values (so variants of one defect deduplicate).
 */

import { createHash } from 'node:crypto';
import type { DefectCategory, HttpMethod } from '../domain/models.js';

export function findingFingerprint(
  category: DefectCategory,
  method: HttpMethod,
  pathTemplate: string,
  subject: string
): string {
  const canonical = [category, method.toUpperCase(), pathTemplate, subject.trim().toLowerCase()].join('::');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
