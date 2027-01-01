/**
 * Reporting: run report assembly and JSON/HTML/JUnit artifact writers.
 */

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Finding, RunReport, RunResult, TestCaseResult } from '../domain/models.js';
import type { HistoryEntry } from '../agent/investigator.js';

export const AGENT_VERSION = '1.0.0';
export const REPORT_SCHEMA_VERSION = '1.0';

export function buildRunReport(
  run: RunResult,
  extra: { subgoals: string[]; knowledgeSummary: { resources: number; dependencies: number; invariants: number } }
): RunReport {
  return {
    ...run,
    schemaVersion: REPORT_SCHEMA_VERSION,
    agentVersion: AGENT_VERSION,
    subgoals: extra.subgoals,
    knowledgeSummary: extra.knowledgeSummary
  };
}

async function sha256File(path: string): Promise<{ path: string; sha256: string; bytes: number }> {
  const { readFile } = await import('node:fs/promises');
  const content = await readFile(path);
  return {
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
    bytes: content.byteLength
  };
}

export interface WriteArtifactsArgs {
  dir: string;
  report: RunReport;
  history: HistoryEntry[];
  manifestExtras: { specInfo: { title: string; version: string; format: string }; specSource: string; agentVersion: string };
}

export interface WrittenArtifacts {
  files: string[];
}

export async function writeArtifacts(args: WriteArtifactsArgs): Promise<WrittenArtifacts> {
  const { dir, report, history } = args;
  await mkdir(join(dir, 'regressions'), { recursive: true });
  await mkdir(join(dir, 'reproductions'), { recursive: true });

  const files: string[] = [];

  // report.json
  const reportPath = join(dir, 'report.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  files.push(reportPath);

  // findings.json
  const findingsPath = join(dir, 'findings.json');
  await writeFile(findingsPath, JSON.stringify(report.findings, null, 2), 'utf8');
  files.push(findingsPath);

  // coverage.json
  const coveragePath = join(dir, 'coverage.json');
  await writeFile(coveragePath, JSON.stringify(report.coverage, null, 2), 'utf8');
  files.push(coveragePath);

  // history.json (full redacted evidence)
  const historyPath = join(dir, 'history.json');
  await writeFile(historyPath, JSON.stringify(history, null, 2), 'utf8');
  files.push(historyPath);

  // junit.xml
  const junitPath = join(dir, 'junit.xml');
  await writeFile(junitPath, renderJunit(report.runId, history), 'utf8');
  files.push(junitPath);

  // report.html
  const htmlPath = join(dir, 'report.html');
  await writeFile(htmlPath, renderHtml(report), 'utf8');
  files.push(htmlPath);

  // run-manifest.json with checksums
  const checksums: Array<{ path: string; sha256: string; bytes: number }> = [];
  for (const file of files) {
    checksums.push(await sha256File(file));
  }
  const manifest = {
    schemaVersion: '1.0',
    agentVersion: args.manifestExtras.agentVersion,
    runId: report.runId,
    objective: report.objective,
    seed: report.seed,
    target: { baseUrl: report.baseUrl, environment: report.environment, mode: report.mode },
    specInfo: args.manifestExtras.specInfo,
    specSource: args.manifestExtras.specSource,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    completion: { status: report.status, reason: report.reason },
    files: checksums.map((c) => ({ path: relative(dir, c.path), sha256: c.sha256, bytes: c.bytes }))
  };
  const manifestPath = join(dir, 'run-manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  files.push(manifestPath);

  return { files };
}

// ---------------------------------------------------------------------------
// HTML rendering
// ---------------------------------------------------------------------------

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderHtml(report: RunReport): string {
  const counters = report.counters;
  const confirmed = report.findings.filter((f) => f.classification === 'CONFIRMED');
  const budgetRows = Object.entries(report.budget.usage)
    .map(([key, value]) => `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(value)}</td></tr>`)
    .join('');

  const coverageRows = report.coverage
    .map(
      (c) => `<tr><td>${escapeHtml(c.operationId)}</td><td>${escapeHtml(c.method)}</td><td>${escapeHtml(c.path)}</td><td>${
        c.tested ? 'yes' : 'no'
      }</td><td>${c.testCases}</td><td>${escapeHtml(c.statusesSeen.join(', ')) || '-'}</td><td>${c.findings}</td></tr>`
    )
    .join('');

  const findingBlocks = report.findings
    .map((finding) => renderFindingHtml(finding))
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>API Testing Agent report ${escapeHtml(report.runId)}</title>
<meta name="viewport" content="width=device-width">
<style>
  :root { color-scheme: light dark; --bg: light-dark(#eef1f3,#14171a); --panel: light-dark(#fff,#1e2226); --ink: light-dark(#101214,#eceff1); --soft: light-dark(#525b63,#a3adb5); --line: light-dark(#cfd6db,#363d43); }
  * { box-sizing: border-box; }
  body { font: 15px/1.5 Inter, "Segoe UI", system-ui, sans-serif; margin: 0 auto; padding: 24px 20px; max-width: 1160px; background: var(--bg); color: var(--ink); overflow-wrap: anywhere; }
  h1 { font-size: 24px; line-height: 1.25; margin: 0; } h2 { font-size: 18px; margin: 28px 0 10px; }
  .cards { display: flex; gap: 12px 32px; flex-wrap: wrap; margin: 20px 0; }
  .card { min-width: 90px; color: var(--soft); font-size: 13px; }
  .card .value { font-size: 22px; line-height: 1.2; font-weight: 700; color: var(--ink); }
  table { border-collapse: collapse; width: 100%; font-size: 14px; background: var(--panel); border-radius: 8px; }
  th, td { border-bottom: 1px solid var(--line); padding: 10px 12px; text-align: left; }
  th { color: var(--soft); font-weight: 500; }
  .finding { background: var(--panel); border-radius: 8px; padding: 16px; margin: 12px 0; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 4px; font-size: 13px; font-weight: 600; color: #fff; background: #5a646c; margin-right: 6px; }
  .badge.confirmed { background: #b3261e; } .badge.suspected { background: #8a5300; }
  pre { background: var(--bg); padding: 10px; border-radius: 6px; overflow-x: auto; font-size: 13px; }
  .muted { color: var(--soft); }
</style>
</head>
<body>
<h1>API Testing Agent — Run ${escapeHtml(report.runId)}</h1>
<p class="muted">Objective: ${escapeHtml(report.objective)} · Target: ${escapeHtml(report.baseUrl)} · Environment: ${escapeHtml(
    report.environment
  )} · Mode: ${escapeHtml(report.mode)} · Seed: ${report.seed}</p>

<div class="cards">
  <div class="card"><div class="value">${counters.testsExecuted}</div>tests executed</div>
  <div class="card"><div class="value">${counters.testsPassed}</div>passed</div>
  <div class="card"><div class="value">${counters.testsFailed}</div>failed</div>
  <div class="card confirmed"><div class="value">${confirmed.length}</div>confirmed defects</div>
  <div class="card"><div class="value">${report.findings.length}</div>findings</div>
  <div class="card"><div class="value">${report.discovery.operations}</div>operations</div>
  <div class="card"><div class="value">${counters.requests}</div>requests</div>
  <div class="card"><div class="value">${escapeHtml(report.status)}</div>completion</div>
</div>

<h2>Findings</h2>
${findingBlocks || '<p>No defect findings.</p>'}

<h2>Operation coverage</h2>
<table>
<thead><tr><th>Operation</th><th>Method</th><th>Path</th><th>Tested</th><th>Test cases</th><th>Statuses seen</th><th>Findings</th></tr></thead>
<tbody>${coverageRows}</tbody>
</table>

<h2>Budget usage</h2>
<table><thead><tr><th>Budget</th><th>Used</th></tr></thead><tbody>${budgetRows}</tbody></table>

${
  report.warnings.length > 0
    ? `<h2>Warnings</h2><ul>${report.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
    : ''
}
<p class="muted">api-testing-agent ${escapeHtml(report.agentVersion)} · schema ${escapeHtml(report.schemaVersion)} · all sensitive values redacted</p>
</body>
</html>`;
}

function renderFindingHtml(finding: Finding): string {
  const observations = finding.observations
    .slice(0, 3)
    .map(
      (o) => `<div class="observation"><pre>${escapeHtml(
        JSON.stringify({ testCase: o.testCaseId, status: o.response?.status, assertion: o.assertion, violation: o.violation }, null, 2)
      )}</pre></div>`
    )
    .join('\n');
  return `<div class="finding ${escapeHtml(finding.classification.toLowerCase())}">
<div><span class="badge ${escapeHtml(finding.classification.toLowerCase())}">${escapeHtml(finding.classification)}</span>
<span class="badge">${escapeHtml(finding.category)}</span>
<strong>${escapeHtml(finding.operation.method)} ${escapeHtml(finding.operation.path)}</strong> · ${escapeHtml(finding.subject)}</div>
<p>${escapeHtml(finding.summary)}</p>
<p>Expected: <strong>${escapeHtml(finding.expected)}</strong> · Actual: <strong>${escapeHtml(finding.actual)}</strong></p>
<p class="muted">confidence ${finding.confidence} · observations ${finding.observations.length} · reproduction ${escapeHtml(
    finding.reproduction.status
  )}${finding.reproduction.note !== undefined ? ` (${escapeHtml(finding.reproduction.note)})` : ''}${
    finding.regression !== undefined ? ` · regression: ${escapeHtml(finding.regression.name)}` : ''
  }</p>
${observations}
</div>`;
}

// ---------------------------------------------------------------------------
// JUnit rendering
// ---------------------------------------------------------------------------

export function renderJunit(runId: string, history: HistoryEntry[]): string {
  const suiteName = `api-agent-${runId}`;
  const total = history.length;
  const failures = history.filter((h) => h.result.status === 'failed').length;
  const errors = history.filter((h) => h.result.status === 'errored').length;
  const skipped = history.filter((h) => ['blocked', 'skipped'].includes(h.result.status)).length;

  const cases = history
    .map((entry) => {
      const name = escapeXml(entry.testCase.id);
      const classname = escapeXml(entry.testCase.operationId);
      const duration = durationSeconds(entry.result);
      const failedAssertions = entry.result.assertions.filter((a) => a.outcome === 'failed');
      const body =
        entry.result.status === 'failed' && failedAssertions.length > 0
          ? failedAssertions
              .map(
                (a) =>
                  `<failure message="${escapeXml(a.message ?? a.assertion.description)}" type="${escapeXml(a.assertion.type)}">${escapeXml(
                    `${a.expected ?? ''} | ${a.actual ?? ''}`
                  )}</failure>`
              )
              .join('')
          : entry.result.status === 'errored'
            ? `<error message="${escapeXml(entry.result.error?.message ?? 'error')}" type="${escapeXml(
                entry.result.error?.code ?? 'ERROR'
              )}"/>`
            : ['blocked', 'skipped'].includes(entry.result.status)
              ? `<skipped message="${escapeXml(entry.result.error?.message ?? 'skipped')}"/>`
              : '';
      return `    <testcase name="${name}" classname="${classname}" time="${duration}">${body}</testcase>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="${escapeXml(suiteName)}" tests="${total}" failures="${failures}" errors="${errors}" skipped="${skipped}">
${cases}
  </testsuite>
</testsuites>
`;
}

function durationSeconds(result: TestCaseResult): string {
  const started = Date.parse(result.startedAt);
  const finished = Date.parse(result.finishedAt);
  if (Number.isNaN(started) || Number.isNaN(finished)) return '0';
  return ((finished - started) / 1000).toFixed(3);
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
