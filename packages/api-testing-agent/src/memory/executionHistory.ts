/**
 * Execution history and API knowledge persistence (run-scoped memory).
 * Everything stored is redacted before it reaches this layer.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApiKnowledge, ApiObservation, TestCase, TestCaseResult } from '../domain/models.js';
import type { HistoryEntry } from '../agent/investigator.js';

export class ExecutionHistory {
  private readonly entries: HistoryEntry[] = [];

  record(entry: HistoryEntry): void {
    this.entries.push(entry);
  }

  all(): HistoryEntry[] {
    return [...this.entries];
  }

  byOperation(): Map<string, HistoryEntry[]> {
    const map = new Map<string, HistoryEntry[]>();
    for (const entry of this.entries) {
      const list = map.get(entry.testCase.operationId) ?? [];
      list.push(entry);
      map.set(entry.testCase.operationId, list);
    }
    return map;
  }

  testCases(): TestCase[] {
    return this.entries.map((e) => e.testCase);
  }

  results(): TestCaseResult[] {
    return this.entries.map((e) => e.result);
  }
}

export interface KnowledgeSnapshot {
  specInfo: ApiKnowledge['spec']['specInfo'];
  resources: Array<{ name: string; pathTemplate: string; provenance: string }>;
  dependencies: Array<{ from: string; to: string; param: string; provenance: string }>;
  invariants: Array<{ operationId: string; expression: string }>;
  observations: ApiObservation[];
}

export function knowledgeSnapshot(knowledge: ApiKnowledge): KnowledgeSnapshot {
  return {
    specInfo: knowledge.spec.specInfo,
    resources: knowledge.resources.map((r) => ({ name: r.name, pathTemplate: r.pathTemplate, provenance: r.provenance })),
    dependencies: knowledge.dependencies.map((d) => ({ from: d.fromOperationId, to: d.toOperationId, param: d.param, provenance: d.provenance })),
    invariants: knowledge.invariants.map((i) => ({ operationId: i.operationId, expression: i.invariant.expression })),
    observations: knowledge.observations
  };
}

export async function persistKnowledge(dir: string, knowledge: ApiKnowledge): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'knowledge.json');
  await writeFile(path, JSON.stringify(knowledgeSnapshot(knowledge), null, 2), 'utf8');
  return path;
}

export async function loadKnowledgeSnapshot(path: string): Promise<KnowledgeSnapshot> {
  const text = await readFile(path, 'utf8');
  return JSON.parse(text) as KnowledgeSnapshot;
}
