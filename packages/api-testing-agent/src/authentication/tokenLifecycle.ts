/**
 * Authentication engine: profile application with token lifecycle.
 *
 * Supported profiles: bearer, apiKey (header/query/cookie), basic, custom
 * header, OAuth2 client credentials, login-endpoint token, cookie (static or
 * login-captured). Tokens are cached in memory only, refreshed on
 * invalidation (401), and every resolved secret is registered with the
 * Redactor so it can never leak into artifacts.
 */

import type { AuthProfileConfig } from '../domain/config.js';
import type { Redactor } from '../domain/redaction.js';
import type { CredentialProvider } from './credentialProvider.js';
import type { HttpClient, HttpExecOptions, HttpOutcome } from '../execution/httpClient.js';
import { joinUrl } from '../execution/requestBuilder.js';
import { ApiAgentError } from '../domain/errors.js';

interface CachedCredential {
  headers: Record<string, string>;
  query?: Record<string, string>;
  expiresAt?: number;
}

export interface AppliedAuth {
  headers: Record<string, string>;
  query?: Record<string, string>;
}

export class AuthManager {
  private readonly cache = new Map<string, CachedCredential>();

  constructor(
    private readonly profiles: Map<string, AuthProfileConfig>,
    private readonly credentials: CredentialProvider,
    private readonly redactor: Redactor,
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly execOptions: () => HttpExecOptions
  ) {}

  hasProfile(name: string | undefined): boolean {
    if (name === undefined) return false;
    return this.profiles.has(name);
  }

  defaultProfileName(): string | undefined {
    return this.profiles.get('') !== undefined ? '' : [...this.profiles.keys()][0];
  }

  invalidate(profileName: string): void {
    this.cache.delete(profileName);
  }

  async apply(profileName: string | undefined): Promise<AppliedAuth> {
    if (profileName === undefined) return { headers: {} };
    const profile = this.profiles.get(profileName);
    if (profile === undefined) {
      throw new ApiAgentError('AUTH_ERROR', `Unknown auth profile '${profileName}'`);
    }
    const cached = this.cache.get(profileName);
    if (cached !== undefined && (cached.expiresAt === undefined || cached.expiresAt > Date.now())) {
      return { headers: { ...cached.headers }, query: cached.query ? { ...cached.query } : undefined };
    }
    const fresh = await this.acquire(profile, profileName);
    this.cache.set(profileName, fresh);
    return { headers: { ...fresh.headers }, query: fresh.query ? { ...fresh.query } : undefined };
  }

  private async acquire(profile: AuthProfileConfig, profileName: string): Promise<CachedCredential> {
    switch (profile.type) {
      case 'bearer': {
        const token = this.credentials.require(profile.tokenEnv);
        this.redactor.registerSecrets(token);
        const prefix = profile.tokenPrefix ?? 'Bearer';
        return { headers: { authorization: `${prefix} ${token}` } };
      }
      case 'apiKey': {
        const value = this.credentials.require(profile.valueEnv);
        this.redactor.registerSecrets(value);
        if (profile.in === 'header') return { headers: { [profile.name]: value } };
        if (profile.in === 'query') return { headers: {}, query: { [profile.name]: value } };
        return { headers: { cookie: `${profile.name}=${value}` } };
      }
      case 'basic': {
        const username = this.credentials.require(profile.usernameEnv);
        const password = this.credentials.require(profile.passwordEnv);
        this.redactor.registerSecrets(password);
        const encoded = Buffer.from(`${username}:${password}`).toString('base64');
        this.redactor.registerSecrets(encoded);
        return { headers: { authorization: `Basic ${encoded}` } };
      }
      case 'header': {
        const value = this.credentials.require(profile.valueEnv);
        this.redactor.registerSecrets(value);
        return { headers: { [profile.headerName]: value } };
      }
      case 'oauth2': {
        const tokenUrl = /^https?:\/\//i.test(profile.tokenUrl)
          ? profile.tokenUrl
          : joinUrl(this.baseUrl, profile.tokenUrl);
        const clientId = this.credentials.require(profile.clientIdEnv);
        const clientSecret = this.credentials.require(profile.clientSecretEnv);
        this.redactor.registerSecrets(clientId, clientSecret);
        const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
        const body = new URLSearchParams({ grant_type: 'client_credentials' });
        if (profile.authStyle === 'body') {
          body.set('client_id', clientId);
          body.set('client_secret', clientSecret);
        } else {
          headers['authorization'] = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
          this.redactor.registerSecrets(headers['authorization'] as string);
        }
        if (profile.scopes !== undefined && profile.scopes.length > 0) {
          body.set('scope', profile.scopes.join(' '));
        }
        const outcome = await this.postForm(tokenUrl, headers, body.toString());
        const token = extractToken(outcome, profile.tokenPath ?? 'access_token');
        this.redactor.registerSecrets(token);
        const expiresIn = extractNumber(outcome, 'expires_in');
        return {
          headers: { authorization: `Bearer ${token}` },
          expiresAt: expiresIn !== undefined ? Date.now() + Math.max(0, expiresIn - 60) * 1000 : undefined
        };
      }
      case 'login': {
        const username = this.credentials.require(profile.usernameEnv);
        const password = this.credentials.require(profile.passwordEnv);
        this.redactor.registerSecrets(password);
        const loginUrl = joinUrl(this.baseUrl, profile.loginPath);
        const outcome = await this.postJson(loginUrl, { username, password }, profile.method ?? 'POST');
        const token = extractToken(outcome, profile.tokenPath ?? 'token');
        this.redactor.registerSecrets(token);
        const prefix = profile.tokenPrefix ?? 'Bearer';
        return { headers: { authorization: `${prefix} ${token}` } };
      }
      case 'cookie': {
        if (profile.cookieValueEnv !== undefined) {
          const value = this.credentials.require(profile.cookieValueEnv);
          this.redactor.registerSecrets(value);
          return { headers: { cookie: `${profile.cookieName}=${value}` } };
        }
        if (profile.loginPath !== undefined && profile.usernameEnv !== undefined && profile.passwordEnv !== undefined) {
          const username = this.credentials.require(profile.usernameEnv);
          const password = this.credentials.require(profile.passwordEnv);
          this.redactor.registerSecrets(password);
          const loginUrl = joinUrl(this.baseUrl, profile.loginPath);
          const outcome = await this.postJson(loginUrl, { username, password }, profile.method ?? 'POST');
          const setCookies = outcome.ok ? outcome.result.headers['set-cookie'] : undefined;
          const cookiePair = pickCookie(setCookies, profile.cookieName);
          if (cookiePair === undefined) {
            throw new ApiAgentError('AUTH_ERROR', `Login at ${profile.loginPath} did not set cookie '${profile.cookieName}'`);
          }
          this.redactor.registerSecrets(cookiePair);
          return { headers: { cookie: cookiePair } };
        }
        throw new ApiAgentError('AUTH_ERROR', "Cookie profile requires cookieValueEnv or loginPath with credentials");
      }
      default: {
        void profileName;
        throw new ApiAgentError('AUTH_ERROR', `Unsupported auth profile type`);
      }
    }
  }

  private async postJson(url: string, body: unknown, method: string): Promise<HttpOutcome> {
    const opts = this.execOptions();
    return this.http.request(
      { method, url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      { ...opts, redirectPolicy: 'manual-same-origin' }
    );
  }

  private async postForm(url: string, headers: Record<string, string>, body: string): Promise<HttpOutcome> {
    const opts = this.execOptions();
    return this.http.request({ method: 'POST', url, headers, body }, { ...opts, redirectPolicy: 'manual-same-origin' });
  }
}

function extractToken(outcome: HttpOutcome, tokenPath: string): string {
  if (!outcome.ok) {
    throw new ApiAgentError('AUTH_ERROR', `Token endpoint request failed: ${outcome.failure.kind}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.result.bodyText ?? '');
  } catch {
    throw new ApiAgentError('AUTH_ERROR', 'Token endpoint returned a non-JSON body');
  }
  const value = getByPath(parsed, tokenPath);
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiAgentError('AUTH_ERROR', `Token endpoint response did not contain a token at '${tokenPath}'`);
  }
  return value;
}

function extractNumber(outcome: HttpOutcome, field: string): number | undefined {
  if (!outcome.ok) return undefined;
  try {
    const parsed = JSON.parse(outcome.result.bodyText ?? '') as Record<string, unknown>;
    const value = parsed[field];
    return typeof value === 'number' ? value : undefined;
  } catch {
    return undefined;
  }
}

function getByPath(value: unknown, path: string): unknown {
  return path
    .split('.')
    .filter(Boolean)
    .reduce<unknown>((current, segment) => {
      if (current !== null && typeof current === 'object') {
        return (current as Record<string, unknown>)[segment];
      }
      return undefined;
    }, value);
}

function pickCookie(setCookieHeader: string | undefined, cookieName: string): string | undefined {
  if (setCookieHeader === undefined) return undefined;
  // undici joins multiple Set-Cookie values with ", " (best effort split).
  const candidates = setCookieHeader.split(/,(?=[^;]+=)/);
  for (const candidate of candidates) {
    const pair = candidate.split(';')[0]?.trim();
    if (pair !== undefined && pair.startsWith(`${cookieName}=`)) {
      return pair;
    }
  }
  return undefined;
}

export function buildProfileMap(config: {
  auth?: AuthProfileConfig;
  authProfiles?: AuthProfileConfig[];
}): Map<string, AuthProfileConfig> {
  const map = new Map<string, AuthProfileConfig>();
  if (config.auth !== undefined) {
    map.set(config.auth.label ?? '', config.auth);
  }
  for (const profile of config.authProfiles ?? []) {
    const label =
      profile.label ??
      (profile.type === 'apiKey' ? `api-key-${profile.in}-${profile.name}` : `profile-${map.size}`);
    map.set(label, profile);
  }
  return map;
}
