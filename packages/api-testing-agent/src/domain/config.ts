/**
 * Public configuration model. One schema serves both the SDK options object
 * and the CLI config file (YAML/JSON). Unknown keys are rejected by the
 * config validator (see agent/configValidator.ts) so unused values are never
 * silently accepted.
 */

import type { BudgetConfig, EnvironmentClass, RunMode } from './models.js';

export interface TargetConfig {
  baseUrl: string;
  environment: EnvironmentClass;
  /** Default: 'read-only'. Mutations require explicit authorization. */
  mode: RunMode;
  name?: string;
}

export interface NetworkPolicy {
  /** Extra allowed origins (host[:port]) in addition to the target origin. */
  allowedOrigins?: string[];
  /** Allow 127.0.0.0/8 and [::1]. Auto-enabled when target baseUrl is loopback. */
  allowLoopback?: boolean;
  /** Allow RFC1918/link-local ranges. Required for private test networks. */
  allowPrivateNetwork?: boolean;
  /** Default 'manual-same-origin': redirects followed manually, each hop validated. */
  redirectPolicy?: 'manual-same-origin' | 'follow' | 'error';
  maxRedirectHops?: number;
  /** Per-request timeout in milliseconds (default 10000). */
  requestTimeoutMs?: number;
  /** Global rate limit for all requests (requests per second; 0 = unlimited). */
  requestsPerSecond?: number;
}

export interface AuthProfileBase {
  /** Label used to reference this profile from roles (optional for the single unnamed profile). */
  label?: string;
}

export type AuthProfileConfig = AuthProfileBase &
  (
    | { type: 'bearer'; tokenEnv: string; tokenPrefix?: string }
    | { type: 'apiKey'; in: 'header' | 'query' | 'cookie'; name: string; valueEnv: string }
    | { type: 'basic'; usernameEnv: string; passwordEnv: string }
    | { type: 'header'; headerName: string; valueEnv: string }
    | {
        type: 'oauth2';
        flow: 'client_credentials';
        tokenUrl: string;
        clientIdEnv: string;
        clientSecretEnv: string;
        scopes?: string[];
        /** Where the token lives in the response. Default 'access_token'. */
        tokenPath?: string;
        /** How credentials are sent: 'basic-header' (default) or 'body'. */
        authStyle?: 'basic-header' | 'body';
      }
    | {
        /** Login endpoint issuing a token (common internal pattern). */
        type: 'login';
        loginPath: string;
        method?: string;
        usernameEnv: string;
        passwordEnv: string;
        /** JSON pointer-ish path to the token in the response. Default 'token'. */
        tokenPath?: string;
        tokenPrefix?: string;
      }
    | {
        /** Static cookie value from env, or a login request whose Set-Cookie is captured. */
        type: 'cookie';
        cookieName: string;
        cookieValueEnv?: string;
        loginPath?: string;
        method?: string;
        usernameEnv?: string;
        passwordEnv?: string;
      }
  );

export interface TestRoleConfig {
  name: string;
  /** Reference to a named auth profile; omit for anonymous. */
  auth?: string;
  /** Tags this role is expected to reach (2xx). */
  allowedTags?: string[];
  /** Tags this role is expected to be denied on (403). */
  deniedTags?: string[];
  description?: string;
}

export interface AgentConfig {
  target: TargetConfig;
  network?: NetworkPolicy;
  /** Single default profile (unnamed). */
  auth?: AuthProfileConfig;
  /** Named profiles for multi-role testing. */
  authProfiles?: AuthProfileConfig[];
  roles?: TestRoleConfig[];
  /** Default budgets applied to every run unless overridden per run. */
  defaults?: BudgetConfig;
  /** Where run artifacts are written. Default './api-agent-runs'. */
  outputDir?: string;
  /** Persist run artifacts (report, findings, regressions). Default true. */
  persistRuns?: boolean;
}
