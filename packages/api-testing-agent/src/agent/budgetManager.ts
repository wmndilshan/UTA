/**
 * Budget manager: enforces every configured budget (requests, operations,
 * test cases, duration, response bytes, concurrency, retries, LLM calls and
 * cost). Unknown budget keys are rejected at config validation, so unused
 * configuration values are never accepted silently.
 */

import type { AgentEvent } from '../domain/events.js';
import type { BudgetConfig, BudgetUsage } from '../domain/models.js';

export type BudgetKind = 'maxRequests' | 'maxOperations' | 'maxTestCases' | 'maxDurationMs' | 'maxResponseBytes' | 'maxConcurrency' | 'maxRetries' | 'maxLlmCalls' | 'maxCostUsd';

export class BudgetManager {
  private readonly config: BudgetConfig;
  private readonly startedAt: number;
  private readonly emit: (event: AgentEvent) => void;
  private readonly runId: string;
  private readonly exhaustedKinds = new Set<BudgetKind>();

  private requests = 0;
  private operations = 0;
  private testCases = 0;
  private retries = 0;
  private responseBytes = 0;
  private llmCalls = 0;
  private costUsd = 0;
  private observedConcurrency = 0;

  constructor(runId: string, config: BudgetConfig, emit: (event: AgentEvent) => void) {
    this.runId = runId;
    this.config = { ...config };
    this.startedAt = Date.now();
    this.emit = emit;
  }

  usage(): BudgetUsage {
    return {
      requests: this.requests,
      operations: this.operations,
      testCases: this.testCases,
      elapsedMs: Date.now() - this.startedAt,
      responseBytes: this.responseBytes,
      maxConcurrency: this.observedConcurrency,
      retries: this.retries,
      llmCalls: this.llmCalls,
      costUsd: this.costUsd
    };
  }

  configured(): BudgetConfig {
    return { ...this.config };
  }

  private exhausted(kind: BudgetKind, message: string): void {
    if (this.exhaustedKinds.has(kind)) return;
    this.exhaustedKinds.add(kind);
    this.emit({
      type: 'budget.exhausted',
      at: new Date().toISOString(),
      runId: this.runId,
      data: { kind, message, usage: this.usage() }
    });
  }

  isExhausted(): BudgetKind | null {
    if (this.config.maxRequests !== undefined && this.requests >= this.config.maxRequests) return 'maxRequests';
    if (this.config.maxTestCases !== undefined && this.testCases >= this.config.maxTestCases) return 'maxTestCases';
    if (this.config.maxOperations !== undefined && this.operations >= this.config.maxOperations) return 'maxOperations';
    if (this.config.maxDurationMs !== undefined && Date.now() - this.startedAt >= this.config.maxDurationMs) return 'maxDurationMs';
    if (this.config.maxRetries !== undefined && this.retries >= this.config.maxRetries) return 'maxRetries';
    if (this.config.maxLlmCalls !== undefined && this.llmCalls >= this.config.maxLlmCalls) return 'maxLlmCalls';
    if (this.config.maxCostUsd !== undefined && this.costUsd >= this.config.maxCostUsd) return 'maxCostUsd';
    return null;
  }

  listExhaustedKinds(): BudgetKind[] {
    return [...this.exhaustedKinds];
  }

  canRunTestCase(): boolean {
    const kind = this.isExhausted();
    if (kind !== null) {
      this.exhausted(kind, `budget ${kind} exhausted before executing a test case`);
      return false;
    }
    return true;
  }

  recordTestCase(): void {
    this.testCases += 1;
  }

  recordOperation(): void {
    this.operations += 1;
  }

  canMakeRequest(): boolean {
    if (this.config.maxRequests !== undefined && this.requests >= this.config.maxRequests) {
      this.exhausted('maxRequests', `request budget of ${this.config.maxRequests} exhausted`);
      return false;
    }
    if (this.config.maxDurationMs !== undefined && Date.now() - this.startedAt >= this.config.maxDurationMs) {
      this.exhausted('maxDurationMs', `duration budget of ${this.config.maxDurationMs}ms exhausted`);
      return false;
    }
    return true;
  }

  recordRequest(): void {
    this.requests += 1;
  }

  addResponseBytes(bytes: number): void {
    this.responseBytes += bytes;
    if (this.config.maxResponseBytes !== undefined && this.responseBytes > this.config.maxResponseBytes) {
      this.exhausted('maxResponseBytes', `cumulative response bytes exceeded ${this.config.maxResponseBytes}`);
    }
  }

  canRetry(): boolean {
    if (this.config.maxRetries !== undefined && this.retries >= this.config.maxRetries) {
      this.exhausted('maxRetries', `retry budget of ${this.config.maxRetries} exhausted`);
      return false;
    }
    return true;
  }

  recordRetry(): void {
    this.retries += 1;
  }

  maxConcurrency(): number {
    return this.config.maxConcurrency ?? 1;
  }

  recordConcurrency(active: number): void {
    if (active > this.observedConcurrency) this.observedConcurrency = active;
  }

  canCallLlm(): boolean {
    if (this.config.maxLlmCalls !== undefined && this.llmCalls >= this.config.maxLlmCalls) {
      this.exhausted('maxLlmCalls', `LLM call budget of ${this.config.maxLlmCalls} exhausted`);
      return false;
    }
    if (this.config.maxCostUsd !== undefined && this.costUsd >= this.config.maxCostUsd) {
      this.exhausted('maxCostUsd', `cost budget of $${this.config.maxCostUsd} exhausted`);
      return false;
    }
    return true;
  }

  recordLlmCall(costUsd: number): void {
    this.llmCalls += 1;
    this.costUsd += costUsd;
  }
}

export type { EventListener } from '../domain/events.js';
