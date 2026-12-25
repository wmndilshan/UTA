/**
 * Structured error taxonomy. Every error surfaced by the SDK/CLI carries a
 * stable machine-readable code plus optional details.
 */

export type ErrorCode =
  | 'CONFIG_ERROR'
  | 'DISCOVERY_ERROR'
  | 'SPEC_INVALID'
  | 'UNSUPPORTED_SPEC'
  | 'NETWORK_POLICY_VIOLATION'
  | 'BUDGET_EXHAUSTED'
  | 'EXECUTION_ERROR'
  | 'AUTH_ERROR'
  | 'REPLAY_ERROR'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export class ApiAgentError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiAgentError';
    this.code = code;
    this.details = details;
  }

  toJSON(): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export class ConfigError extends ApiAgentError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFIG_ERROR', message, details);
    this.name = 'ConfigError';
  }
}

export class DiscoveryError extends ApiAgentError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('DISCOVERY_ERROR', message, details);
    this.name = 'DiscoveryError';
  }
}

export class SpecInvalidError extends ApiAgentError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('SPEC_INVALID', message, details);
    this.name = 'SpecInvalidError';
  }
}

export class NetworkPolicyViolation extends ApiAgentError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('NETWORK_POLICY_VIOLATION', message, details);
    this.name = 'NetworkPolicyViolation';
  }
}

export class BudgetExhaustedError extends ApiAgentError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('BUDGET_EXHAUSTED', message, details);
    this.name = 'BudgetExhaustedError';
  }
}

export function toStructuredError(err: unknown): ApiAgentError {
  if (err instanceof ApiAgentError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new ApiAgentError('INTERNAL_ERROR', message);
}
