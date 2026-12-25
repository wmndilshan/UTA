/**
 * Strict configuration validation: unknown keys are rejected so unused
 * configuration values are never silently accepted.
 */

import type { AgentConfig } from '../domain/config.js';
import { ConfigError } from '../domain/errors.js';

const TARGET_KEYS = new Set(['baseUrl', 'environment', 'mode', 'name']);
const NETWORK_KEYS = new Set(['allowedOrigins', 'allowLoopback', 'allowPrivateNetwork', 'redirectPolicy', 'maxRedirectHops', 'requestTimeoutMs', 'requestsPerSecond']);
const BUDGET_KEYS = new Set([
  'maxRequests',
  'maxOperations',
  'maxTestCases',
  'maxDurationMs',
  'maxResponseBytes',
  'maxConcurrency',
  'maxRetries',
  'maxLlmCalls',
  'maxCostUsd'
]);
const ROOT_KEYS = new Set(['target', 'network', 'auth', 'authProfiles', 'roles', 'defaults', 'outputDir', 'persistRuns']);
const ROLE_KEYS = new Set(['name', 'auth', 'allowedTags', 'deniedTags', 'description']);
const ENVIRONMENTS = new Set(['local', 'test', 'staging', 'production']);
const MODES = new Set(['read-only', 'mutation']);
const REDIRECT_POLICIES = new Set(['manual-same-origin', 'follow', 'error']);

const AUTH_KEYS_BY_TYPE: Record<string, Set<string>> = {
  bearer: new Set(['type', 'tokenEnv', 'tokenPrefix', 'label']),
  apiKey: new Set(['type', 'in', 'name', 'valueEnv', 'label']),
  basic: new Set(['type', 'usernameEnv', 'passwordEnv', 'label']),
  header: new Set(['type', 'headerName', 'valueEnv', 'label']),
  oauth2: new Set(['type', 'flow', 'tokenUrl', 'clientIdEnv', 'clientSecretEnv', 'scopes', 'tokenPath', 'authStyle', 'label']),
  login: new Set(['type', 'loginPath', 'method', 'usernameEnv', 'passwordEnv', 'tokenPath', 'tokenPrefix', 'label']),
  cookie: new Set(['type', 'cookieName', 'cookieValueEnv', 'loginPath', 'method', 'usernameEnv', 'passwordEnv', 'label'])
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(record: Record<string, unknown>, allowed: Set<string>, pointer: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new ConfigError(`Unknown configuration key '${pointer}.${key}' (allowed: ${[...allowed].join(', ')})`);
    }
  }
}

function checkString(record: Record<string, unknown>, key: string, pointer: string, required: boolean): string | undefined {
  const value = record[key];
  if (value === undefined) {
    if (required) throw new ConfigError(`Configuration '${pointer}.${key}' is required`);
    return undefined;
  }
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConfigError(`Configuration '${pointer}.${key}' must be a non-empty string`);
  }
  return value;
}

function checkNumber(record: Record<string, unknown>, key: string, pointer: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ConfigError(`Configuration '${pointer}.${key}' must be a non-negative number`);
  }
  return value;
}

function checkEnum<T extends string>(record: Record<string, unknown>, key: string, allowed: Set<string>, pointer: string, fallback: T): T {
  const value = record[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new ConfigError(`Configuration '${pointer}.${key}' must be one of: ${[...allowed].join(', ')}`);
  }
  return value as T;
}

export function validateAgentConfig(config: unknown): AgentConfig {
  if (!isRecord(config)) {
    throw new ConfigError('Agent configuration must be an object');
  }
  checkKeys(config, ROOT_KEYS, 'config');

  const target = config['target'];
  if (!isRecord(target)) {
    throw new ConfigError("Configuration 'config.target' must be an object");
  }
  checkKeys(target, TARGET_KEYS, 'config.target');
  const baseUrl = checkString(target, 'baseUrl', 'config.target', true);
  if (baseUrl !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ConfigError(`Configuration 'config.target.baseUrl' is not a valid URL: ${baseUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ConfigError("Configuration 'config.target.baseUrl' must use http or https");
    }
  }
  const environment = checkEnum(target, 'environment', ENVIRONMENTS, 'config.target', 'test');
  const mode = checkEnum(target, 'mode', MODES, 'config.target', 'read-only');
  if (target['environment'] === 'production' && target['mode'] === 'mutation') {
    throw new ConfigError(
      'Production targets cannot be tested in mutation mode without an explicitly designed safe-testing policy (refused by default).'
    );
  }

  if (config['network'] !== undefined) {
    const network = config['network'];
    if (!isRecord(network)) throw new ConfigError("Configuration 'config.network' must be an object");
    checkKeys(network, NETWORK_KEYS, 'config.network');
    if (network['allowedOrigins'] !== undefined && !Array.isArray(network['allowedOrigins'])) {
      throw new ConfigError("Configuration 'config.network.allowedOrigins' must be an array");
    }
    if (network['maxRedirectHops'] !== undefined) {
      const hops = checkNumber(network, 'maxRedirectHops', 'config.network');
      if (hops !== undefined && hops > 10) {
        throw new ConfigError("Configuration 'config.network.maxRedirectHops' must be <= 10");
      }
    }
    checkEnum(network, 'redirectPolicy', REDIRECT_POLICIES, 'config.network', 'manual-same-origin');
  }

  const validateProfile = (value: unknown, pointer: string): void => {
    if (!isRecord(value)) throw new ConfigError(`Configuration '${pointer}' must be an object`);
    const type = checkString(value, 'type', pointer, true);
    if (type === undefined || !AUTH_KEYS_BY_TYPE[type]) {
      throw new ConfigError(`Configuration '${pointer}.type' must be one of: ${Object.keys(AUTH_KEYS_BY_TYPE).join(', ')}`);
    }
    checkKeys(value, AUTH_KEYS_BY_TYPE[type] as Set<string>, pointer);
    if (type === 'apiKey') {
      const inValue = checkString(value, 'in', pointer, true);
      if (inValue !== undefined && !['header', 'query', 'cookie'].includes(inValue)) {
        throw new ConfigError(`Configuration '${pointer}.in' must be header, query or cookie`);
      }
    }
    if (type === 'oauth2' && checkString(value, 'flow', pointer, true) !== 'client_credentials') {
      throw new ConfigError(`Configuration '${pointer}.flow' must be 'client_credentials'`);
    }
    if (type === 'oauth2' || type === 'login' || type === 'cookie' || type === 'bearer' || type === 'apiKey' || type === 'basic' || type === 'header') {
      // Env references validated as strings.
      for (const key of ['tokenEnv', 'valueEnv', 'usernameEnv', 'passwordEnv', 'clientIdEnv', 'clientSecretEnv', 'cookieValueEnv']) {
        if (value[key] !== undefined && typeof value[key] !== 'string') {
          throw new ConfigError(`Configuration '${pointer}.${key}' must be a string (environment variable name)`);
        }
      }
    }
  };

  if (config['auth'] !== undefined) validateProfile(config['auth'], 'config.auth');
  if (config['authProfiles'] !== undefined) {
    if (!Array.isArray(config['authProfiles'])) throw new ConfigError("Configuration 'config.authProfiles' must be an array");
    config['authProfiles'].forEach((profile, i) => validateProfile(profile, `config.authProfiles[${i}]`));
  }

  if (config['roles'] !== undefined) {
    if (!Array.isArray(config['roles'])) throw new ConfigError("Configuration 'config.roles' must be an array");
    for (const role of config['roles']) {
      if (!isRecord(role)) throw new ConfigError('Role configurations must be objects');
      checkKeys(role, ROLE_KEYS, 'config.roles[]');
      checkString(role, 'name', 'config.roles[]', true);
      for (const key of ['allowedTags', 'deniedTags']) {
        if (role[key] !== undefined && !Array.isArray(role[key])) {
          throw new ConfigError(`Role '${String(role['name'])}' ${key} must be an array`);
        }
      }
    }
  }

  if (config['defaults'] !== undefined) {
    const defaults = config['defaults'];
    if (!isRecord(defaults)) throw new ConfigError("Configuration 'config.defaults' must be an object");
    checkKeys(defaults, BUDGET_KEYS, 'config.defaults');
    for (const key of Object.keys(defaults)) checkNumber(defaults, key, 'config.defaults');
  }

  if (config['outputDir'] !== undefined && typeof config['outputDir'] !== 'string') {
    throw new ConfigError("Configuration 'config.outputDir' must be a string");
  }
  if (config['persistRuns'] !== undefined && typeof config['persistRuns'] !== 'boolean') {
    throw new ConfigError("Configuration 'config.persistRuns' must be a boolean");
  }

  return config as unknown as AgentConfig;
}

export function validateBudgetConfig(budget: unknown): void {
  if (budget === undefined) return;
  if (!isRecord(budget)) throw new ConfigError('Budget configuration must be an object');
  checkKeys(budget, BUDGET_KEYS, 'budgets');
  for (const key of Object.keys(budget)) checkNumber(budget, key, 'budgets');
}
