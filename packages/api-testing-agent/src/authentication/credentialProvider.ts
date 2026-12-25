/**
 * Credential sources. Secrets are referenced through environment variable
 * names (or programmatic sources) and are never logged, persisted or included
 * in error messages.
 */

import { ConfigError } from '../domain/errors.js';

export interface CredentialSource {
  resolve(name: string): string | undefined;
}

export class EnvCredentialSource implements CredentialSource {
  resolve(name: string): string | undefined {
    const value = process.env[name];
    return value !== undefined && value.length > 0 ? value : undefined;
  }
}

export class StaticCredentialSource implements CredentialSource {
  constructor(private readonly values: Record<string, string>) {}
  resolve(name: string): string | undefined {
    return this.values[name];
  }
}

export class CredentialProvider {
  constructor(private readonly sources: CredentialSource[]) {}

  optional(name: string): string | undefined {
    for (const source of this.sources) {
      const value = source.resolve(name);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /** Errors never contain the credential value, only the reference name. */
  require(name: string): string {
    const value = this.optional(name);
    if (value === undefined) {
      throw new ConfigError(`Credential '${name}' is not set in any configured source`);
    }
    return value;
  }
}

export function createCredentialProvider(extra?: CredentialSource): CredentialProvider {
  const sources: CredentialSource[] = [];
  if (extra) sources.push(extra);
  sources.push(new EnvCredentialSource());
  return new CredentialProvider(sources);
}
