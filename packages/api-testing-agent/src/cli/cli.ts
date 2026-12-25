#!/usr/bin/env node
/**
 * api-agent CLI: independently usable command line interface.
 *
 * Exit codes: 0 = run clean (no confirmed defects) · 1 = confirmed defects
 * found (or failing regressions on replay) · 2 = usage/configuration error ·
 * 3 = run failed (environment or agent error).
 */

import { isAbsolute, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { createApiTestingAgent } from '../agent/apiTestingAgent.js';
import type { AgentConfig } from '../domain/config.js';
import { validateSpecification } from '../discovery/openapiParser.js';
import { ApiAgentError, toStructuredError } from '../domain/errors.js';

const USAGE = `api-agent — standalone intelligent API QA agent

Usage:
  api-agent spec validate <spec-file>                       Validate an OpenAPI/Swagger specification
  api-agent inspect --spec <spec> [--base-url <url>]        Summarize discovery: operations, resources, invariants
  api-agent run --spec <spec> --base-url <url> [options]   Plan and execute a bounded testing run
  api-agent replay --run-id <id> [options]                 Re-execute regression cases from a prior run
  api-agent report --run-id <id> [options]                 Print a summary of a prior run
  api-agent version                                        Print the agent version

Run options:
  --objective <text>        Natural-language objective (default: comprehensive validation)
  --mode <mode>             read-only (default) or mutation
  --allow-mutations         Required together with --mode mutation (explicit authorization)
  --environment <class>     local | test (default) | staging | production
  --config <file>           YAML/JSON agent configuration (auth, roles, network, budgets)
  --auth-type <type>        bearer | apiKey | basic | login | oauth2 | cookie (see docs/CONFIGURATION.md)
  --auth-token-env <name>   Environment variable holding the token/value
  --auth-user-env <name>    Login/basic username environment variable
  --auth-pass-env <name>    Login/basic password environment variable
  --auth-login-path <path>  Login endpoint path (login/cookie profiles)
  --max-requests <n>        Request budget
  --max-test-cases <n>      Test case budget
  --max-duration-ms <n>     Duration budget
  --seed <n>                Deterministic seed (default 42)
  --out-dir <dir>           Run artifact directory (default ./api-agent-runs)
  --json                    Machine-readable JSON output
  --quiet                   Suppress progress lines

Safety: mutation mode requires BOTH --mode mutation and --allow-mutations,
plus a non-production environment. Production targets stay read-only.`;

interface ParsedArgs {
  command: string;
  subcommand?: string;
  flags: Map<string, string | boolean>;
  positionals: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  let command = '';
  let subcommand: string | undefined;

  const valueFlags = new Set([
    'spec', 'base-url', 'objective', 'mode', 'environment', 'config', 'out-dir', 'run-id',
    'max-requests', 'max-test-cases', 'max-duration-ms', 'seed', 'auth-type', 'auth-token-env',
    'auth-user-env', 'auth-pass-env', 'auth-login-path'
  ]);

  const args = [...argv];
  const first = args.shift();
  if (first === undefined) {
    fail(USAGE, 2);
  }
  command = first;
  if (command === 'spec' && args.length > 0 && !args[0]?.startsWith('--')) {
    subcommand = args.shift();
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (key === 'help') {
      console.log(USAGE);
      process.exit(0);
    }
    const inlineMatch = /^([^=]+)=(.*)$/.exec(key);
    if (inlineMatch !== null) {
      flags.set(inlineMatch[1] as string, inlineMatch[2] as string);
      continue;
    }
    if (valueFlags.has(key)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('--')) {
        fail(`Flag --${key} requires a value.\n\n${USAGE}`, 2);
      }
      flags.set(key, value);
      i += 1;
    } else {
      flags.set(key, true);
    }
  }
  return { command, subcommand, flags, positionals };
}

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

function flagNumber(flags: Map<string, string | boolean>, key: string): number | undefined {
  const value = flags.get(key);
  if (value === undefined || value === true) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    fail(`--${key} must be a non-negative number`, 2);
  }
  return parsed;
}

function buildAgentConfig(flags: Map<string, string | boolean>): AgentConfig {
  const base = flags.get('config');
  let config: Record<string, unknown> = {};
  if (typeof base === 'string') {
    config = loadConfigFileSync(base);
  }

  const target = { ...(config['target'] as Record<string, unknown> | undefined ?? {}) };
  if (typeof flags.get('base-url') === 'string') target['baseUrl'] = flags.get('base-url');
  const environment = typeof flags.get('environment') === 'string' ? flags.get('environment') : target['environment'] ?? 'test';
  const mode = typeof flags.get('mode') === 'string' ? flags.get('mode') : target['mode'] ?? 'read-only';
  target['environment'] = environment;
  target['mode'] = mode;

  if (mode === 'mutation' && flags.get('allow-mutations') !== true) {
    fail('Mutation mode requires the explicit --allow-mutations authorization flag.', 2);
  }
  if (environment === 'production' && mode === 'mutation') {
    fail('Production environments remain read-only (safe-testing policy).', 2);
  }
  config['target'] = target;

  // CLI auth flags override/establish a single default auth profile.
  const authType = flags.get('auth-type');
  if (typeof authType === 'string') {
    const tokenEnv = typeof flags.get('auth-token-env') === 'string' ? flags.get('auth-token-env') : undefined;
    const userEnv = typeof flags.get('auth-user-env') === 'string' ? flags.get('auth-user-env') : undefined;
    const passEnv = typeof flags.get('auth-pass-env') === 'string' ? flags.get('auth-pass-env') : undefined;
    const loginPath = typeof flags.get('auth-login-path') === 'string' ? flags.get('auth-login-path') : undefined;
    let auth: Record<string, unknown> | undefined;
    switch (authType) {
      case 'bearer':
        if (tokenEnv === undefined) fail('--auth-type bearer requires --auth-token-env', 2);
        auth = { type: 'bearer', tokenEnv };
        break;
      case 'login':
        if (userEnv === undefined || passEnv === undefined || loginPath === undefined) {
          fail('--auth-type login requires --auth-user-env, --auth-pass-env and --auth-login-path', 2);
        }
        auth = { type: 'login', loginPath, usernameEnv: userEnv, passwordEnv: passEnv, tokenPath: 'token' };
        break;
      default:
        fail(`--auth-type ${authType} is configured through a config file in this release (see docs/CONFIGURATION.md)`, 2);
    }
    config['auth'] = auth;
  }

  // --out-dir locates stored runs for report/replay as well.
  if (typeof flags.get('out-dir') === 'string') {
    config['outputDir'] = flags.get('out-dir');
  }

  return config as unknown as AgentConfig;
}

function loadConfigFileSync(path: string): Record<string, unknown> {
  const abs = isAbsolute(path) ? path : resolve(process.cwd(), path);
  const text = readFileSync(abs, 'utf8');
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  return parseYaml(trimmed) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const { command, subcommand, flags } = parsed;
  const json = flags.get('json') === true;
  const quiet = flags.get('quiet') === true;

  switch (command) {
    case 'version': {
      console.log(JSON.stringify({ name: 'api-testing-agent', version: '1.0.0' }));
      return;
    }
    case 'help':
    case '--help':
    case '-h': {
      console.log(USAGE);
      return;
    }
    case 'spec': {
      if (subcommand !== 'validate') fail(`Unknown 'spec' subcommand '${subcommand ?? ''}'. Usage: api-agent spec validate <file>`, 2);
      const file = parsed.positionals[0];
      if (file === undefined) fail('spec validate requires a specification file.\n\n' + USAGE, 2);
      const validation = await validateSpecification(file);
      if (json) {
        console.log(JSON.stringify(validation, null, 2));
      } else {
        if (validation.valid) {
          console.log(`Valid ${validation.specInfo?.format ?? 'spec'} ${validation.specInfo?.version ?? ''}: ${validation.specInfo?.title ?? ''}`);
          for (const warning of validation.warnings) {
            console.log(`  warning [${warning.severity}] ${warning.code}: ${warning.message}`);
          }
        } else {
          console.log('INVALID specification:');
          for (const error of validation.errors) console.log(`  - ${error}`);
        }
      }
      process.exitCode = validation.valid ? 0 : 2;
      return;
    }
    case 'inspect': {
      const spec = flags.get('spec');
      if (typeof spec !== 'string') fail('inspect requires --spec <file>', 2);
      const agentConfig = buildAgentConfig(flags);
      const agent = createApiTestingAgent(agentConfig);
      const outcome = await agent.discover({ specification: spec });
      const knowledge = outcome.knowledge;
      if (json) {
        console.log(JSON.stringify({
          specInfo: knowledge.spec.specInfo,
          operations: knowledge.spec.operations.map((op) => ({ id: op.id, method: op.method, path: op.path, security: op.security.length > 0 })),
          resources: knowledge.resources.map((r) => ({ name: r.name, operations: r.operations })),
          dependencies: knowledge.dependencies,
          invariants: knowledge.invariants,
          pagination: knowledge.paginationOps,
          warnings: outcome.warnings
        }, null, 2));
      } else {
        console.log(`${knowledge.spec.specInfo.format} ${knowledge.spec.specInfo.version} — ${knowledge.spec.specInfo.title}`);
        console.log(`Operations (${knowledge.spec.operations.length}):`);
        for (const op of knowledge.spec.operations) {
          const secured = op.security.length > 0 ? ' [secured]' : '';
          console.log(`  ${op.method.padEnd(7)} ${op.path}${secured}`);
        }
        console.log(`Resources (${knowledge.resources.length}):`);
        for (const resource of knowledge.resources) {
          console.log(`  ${resource.name} (${resource.provenance}) -> ${JSON.stringify(resource.operations)}`);
        }
        if (knowledge.invariants.length > 0) {
          console.log(`Invariants (${knowledge.invariants.length}):`);
          for (const invariant of knowledge.invariants) {
            console.log(`  ${invariant.operationId}: ${invariant.invariant.expression}`);
          }
        }
        for (const warning of outcome.warnings) console.log(`  warning: ${warning}`);
      }
      return;
    }
    case 'run': {
      const spec = flags.get('spec');
      const baseUrl = flags.get('base-url');
      if (typeof spec !== 'string') fail('run requires --spec <file>', 2);
      if (typeof baseUrl !== 'string') fail('run requires --base-url <url>', 2);
      const agentConfig = buildAgentConfig(flags);
      const agent = createApiTestingAgent(agentConfig);
      const budgets: Record<string, number> = {};
      const maxRequests = flagNumber(flags, 'max-requests');
      if (maxRequests !== undefined) budgets['maxRequests'] = maxRequests;
      const maxTestCases = flagNumber(flags, 'max-test-cases');
      if (maxTestCases !== undefined) budgets['maxTestCases'] = maxTestCases;
      const maxDurationMs = flagNumber(flags, 'max-duration-ms');
      if (maxDurationMs !== undefined) budgets['maxDurationMs'] = maxDurationMs;

      if (!quiet && !json) {
        agent.on('run.started', (e) => console.error(`[run] started: ${String(e.data['objective'])}`));
        agent.on('discovery.completed', (e) => console.error(`[discovery] ${String(e.data['operations'])} operations`));
        agent.on('plan.created', (e) => console.error(`[plan] ${String(e.data['items'])} items, ${String(e.data['workflows'])} workflows`));
        agent.on('request.completed', (e) => console.error(`[req] ${String(e.data['method'])} ${String(e.data['path'])} -> ${String(e.data['status'])}`));
        agent.on('finding.detected', (e) => console.error(`[finding] ${String(e.data['classification'])} ${String(e.data['category'])} ${String(e.data['subject'])}`));
        agent.on('budget.exhausted', (e) => console.error(`[budget] ${String(e.data['message'])}`));
      }

      const objective = typeof flags.get('objective') === 'string' ? (flags.get('objective') as string) : undefined;
      const seed = flagNumber(flags, 'seed') ?? 42;
      const result = await agent.run(
        { discovery: { specification: spec }, objective },
        {
          budgets,
          seed,
          persist: flags.get('persist') !== false,
          outputDir: typeof flags.get('out-dir') === 'string' ? (flags.get('out-dir') as string) : undefined
        }
      );

      if (json) {
        console.log(JSON.stringify({
          runId: result.runId,
          status: result.status,
          confirmed: result.findings.filter((f) => f.classification === 'CONFIRMED').length,
          findings: result.findings.map((f) => ({ id: f.id, category: f.category, classification: f.classification, subject: f.subject, summary: f.summary })),
          counters: result.counters,
          budget: result.budget,
          artifacts: result.artifacts
        }, null, 2));
      } else {
        const confirmed = result.findings.filter((f) => f.classification === 'CONFIRMED');
        console.log(`Run ${result.runId}: ${result.status}`);
        console.log(`  operations discovered: ${result.discovery.operations}`);
        console.log(`  tests executed: ${result.counters.testsExecuted} (passed ${result.counters.testsPassed}, failed ${result.counters.testsFailed})`);
        console.log(`  requests: ${result.budget.usage.requests}`);
        console.log(`  findings: ${result.findings.length} (${confirmed.length} confirmed)`);
        for (const finding of confirmed) {
          console.log(`  CONFIRMED ${finding.category}: ${finding.operation.method} ${finding.operation.path} ${finding.subject}`);
        }
        if (result.artifacts.files.length > 0) {
          console.log(`  artifacts: ${result.artifacts.dir}`);
          console.log(`  report:   ${result.artifacts.dir}/report.html`);
        }
      }
      process.exitCode = result.status === 'failed' ? 3 : confirmedDefects(result) ? 1 : 0;
      return;
    }
    case 'report': {
      const runId = flags.get('run-id');
      if (typeof runId !== 'string') fail('report requires --run-id <id>', 2);
      // Lookup-only command: no live target required.
      const lookupConfig =
        flags.get('base-url') !== undefined || flags.get('config') !== undefined
          ? buildAgentConfig(flags)
          : { target: { baseUrl: 'http://127.0.0.1:1', environment: 'test', mode: 'read-only' }, outputDir: typeof flags.get('out-dir') === 'string' ? (flags.get('out-dir') as string) : undefined };
      const agent = createApiTestingAgent(lookupConfig);
      const report = await agent.getReport(runId);
      if (json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Run ${report.runId} — ${report.status}`);
        console.log(`Objective: ${report.objective}`);
        console.log(`Target: ${report.baseUrl} (${report.environment}, ${report.mode}), seed ${report.seed}`);
        console.log(`Tests: ${report.counters.testsExecuted} executed, ${report.counters.testsPassed} passed, ${report.counters.testsFailed} failed`);
        console.log(`Findings: ${report.findings.length} total, ${report.findings.filter((f) => f.classification === 'CONFIRMED').length} confirmed`);
        for (const finding of report.findings) {
          console.log(`  [${finding.classification}] ${finding.category} — ${finding.operation.method} ${finding.operation.path} ${finding.subject}`);
          console.log(`    expected: ${finding.expected}`);
          console.log(`    actual:   ${finding.actual}`);
        }
      }
      return;
    }
    case 'replay': {
      const runId = flags.get('run-id');
      if (typeof runId !== 'string') fail('replay requires --run-id <id>', 2);
      const replayConfig =
        flags.get('base-url') !== undefined || flags.get('config') !== undefined
          ? buildAgentConfig(flags)
          : { target: { baseUrl: 'http://127.0.0.1:1', environment: 'test', mode: 'read-only' }, outputDir: typeof flags.get('out-dir') === 'string' ? (flags.get('out-dir') as string) : undefined };
      const agent = createApiTestingAgent(replayConfig);
      const outcome = await agent.replay(runId, {
        baseUrl: typeof flags.get('base-url') === 'string' ? (flags.get('base-url') as string) : undefined
      });
      if (json) {
        console.log(JSON.stringify(outcome, null, 2));
      } else {
        console.log(`Replay of ${runId}: ${outcome.passed} passed, ${outcome.failed} failed, ${outcome.skipped} skipped`);
        for (const regression of outcome.cases) {
          console.log(`  ${regression.skipped ? 'SKIP' : regression.passed ? 'GREEN' : 'RED  '} ${regression.name}${regression.failure !== undefined ? ` — ${regression.failure}` : ''}`);
        }
      }
      process.exitCode = outcome.failed > 0 || outcome.passed === 0 ? 1 : 0;
      return;
    }
    default:
      fail(`Unknown command '${command}'.\n\n${USAGE}`, 2);
  }
}

function confirmedDefects(result: { findings: Array<{ classification: string }> }): boolean {
  return result.findings.some((f) => f.classification === 'CONFIRMED');
}

main().catch((err: unknown) => {
  const structured = toStructuredError(err);
  if (structured instanceof ApiAgentError && (structured.code === 'CONFIG_ERROR' || structured.code === 'SPEC_INVALID' || structured.code === 'UNSUPPORTED_SPEC')) {
    console.error(structured.message);
    process.exit(2);
  }
  console.error(`Run failed: ${structured.code} — ${structured.message}`);
  process.exit(3);
});
