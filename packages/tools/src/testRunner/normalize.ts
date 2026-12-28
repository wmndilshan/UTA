/**
 * normalize real test-runner output into structured failures.
 * Prefer machine-readable patterns; keep raw provenance.
 * accurate node:test / TAP segmentation without false grouping.
 */
import { createHash } from "node:crypto"

export type NormalizedFailureCategory =
  | "application_functional_defect"
  | "test_code_defect"
  | "agent_execution_defect"
  | "environment_configuration_error"
  | "missing_dependency"
  | "missing_credentials"
  | "port_conflict"
  | "timeout"
  | "flaky_test"
  | "expected_restriction"
  | "inconclusive"
  | "process_crash"

export interface NormalizedFailure {
  testName: string
  suite?: string
  file?: string
  line?: number
  category: NormalizedFailureCategory
  assertion?: string
  expected?: string
  actual?: string
  errorType?: string
  stackTrace: string[]
  sourceHints: Array<{ file: string; line?: number; symbol?: string }>
  durationMs?: number
  retryCount?: number
  signature: string
  rawExcerpt: string
}

export interface NormalizedTestReport {
  framework: string
  command: string
  exitCode: number | null
  passed: number
  failed: number
  skipped: number
  failures: NormalizedFailure[]
  clusters: Array<{ signature: string; count: number; testNames: string[] }>
  summary: string
  provenance: { stdoutBytes: number; stderrBytes: number }
  /** How failures were segmented (for diagnostics). */
  segmentation?: "node_unicode" | "tap" | "vitest_jest" | "pytest" | "fallback" | "none"
}

function signatureOf(parts: string[]): string {
  const cleaned = parts
    .filter(Boolean)
    .map(p => p
      .replace(/file:\/\/\/[^\s)]+/g, "<path>")
      .replace(/\/tmp\/[^\s)]+/g, "<tmp>")
      .replace(/:\d+:\d+/g, "")
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.Z+-]+/g, "<ts>")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase())
  return createHash("sha256").update(cleaned.join("|")).digest("hex").slice(0, 16)
}

function classifyText(text: string): NormalizedFailureCategory {
  if (/cannot find module|modulenotfounderror|enoent.*node_modules|no module named/i.test(text)) return "missing_dependency"
  if (/missing.*(api[_-]?key|token|secret|password|credential)|unauthorized|authentication required/i.test(text)) return "missing_credentials"
  if (/eaddrinuse|port.*already in use|address already in use/i.test(text)) return "port_conflict"
  if (/timed?\s*out|timeout exceeded|etimedout/i.test(text)) return "timeout"
  if (/flaky|intermittent|retrying/i.test(text)) return "flaky_test"
  if (/expected.*restriction|permission denied|forbidden.*expected/i.test(text)) return "expected_restriction"
  if (/fatal|segmentation fault|uncaught exception|process crashed/i.test(text) && !/AssertionError/i.test(text)) return "process_crash"
  if (/selector.*(not found|invalid)|query malformed/i.test(text) && /\.(test|spec)\./i.test(text)) return "test_code_defect"
  if (/agent|planning failed|unknown action|stale_snapshot/i.test(text)) return "agent_execution_defect"
  if (/assert|expected|actual|not equal|tobe|toequal|AssertionError|TypeError|FAIL:/i.test(text)) return "application_functional_defect"
  if (/econnrefused|enotfound|network/i.test(text)) return "environment_configuration_error"
  return "inconclusive"
}

function extractStack(text: string): string[] {
  return text.split(/\r?\n/)
    .filter(l => /^\s+at\s+/.test(l) || (/:\d+:\d+/.test(l) && /\.(js|ts|py|go|rs)/.test(l)))
    .map(l => l.trim())
    .slice(0, 20)
}

function extractSourceHints(stack: string[]): NormalizedFailure["sourceHints"] {
  const hints: NormalizedFailure["sourceHints"] = []
  for (const frame of stack) {
    const m = frame.match(/(?:file:\/\/)?([^\s()]+?\.(?:js|ts|tsx|jsx|py|go|rs)):(\d+)(?::(\d+))?/)
    if (!m) continue
    const file = m[1]!.replace(/^.*\/(src|test|tests|lib|app)\//, "$1/")
    if (/node_modules|vitest|jest|pytest|node:internal/.test(file)) continue
    hints.push({ file, line: Number(m[2]), symbol: frame.match(/at\s+(\S+)/)?.[1] })
  }
  return hints.slice(0, 8)
}

function parseExpectedActual(text: string): { expected?: string; actual?: string; assertion?: string; errorType?: string } {
  const exp = text.match(/^\s*expected:\s*(.+)$/im)?.[1]?.trim()
    ?? text.match(/[Ee]xpected[:\s]+([^\n]+)/)?.[1]?.trim()
    ?? text.match(/-\s+expected[:\s]*([^\n]+)/i)?.[1]?.trim()
  const act = text.match(/^\s*actual:\s*(.+)$/im)?.[1]?.trim()
    ?? text.match(/[Rr]eceived[:\s]+([^\n]+)/)?.[1]?.trim()
    ?? text.match(/\+\s+actual[:\s]*([^\n]+)/i)?.[1]?.trim()
    ?? text.match(/[Aa]ctual[:\s]+([^\n]+)/)?.[1]?.trim()
  const ne = text.match(/(\d+(?:\.\d+)?)\s*!==\s*(\d+(?:\.\d+)?)/)
  const errorType = text.match(/\b(AssertionError|TypeError|ReferenceError|Error)\b/)?.[1]
  const assertion = text.match(/AssertionError[:\s]+([^\n]+)/)?.[1]?.trim()
    ?? text.match(/assert\.\w+|expect\(/)?.[0]
  // node:test prints error properties as `expected: 110,` — the comma is punctuation, not value.
  const clean = (value: string | undefined) => value?.replace(/[\s,]+$/, "").slice(0, 200)
  return {
    expected: clean(exp ?? ne?.[2]),
    actual: clean(act ?? ne?.[1]),
    assertion: assertion?.slice(0, 200),
    errorType,
  }
}

/** node:test reporter: ✖ name (duration) followed by indented diagnostics until next suite marker. */
function splitNodeUnicodeFailures(text: string): string[] {
  const blocks: string[] = []
  const re = /(?:^|\n)(?:✖|×)\s+([^\n]+)\n([\s\S]*?)(?=(?:\n(?:✖|×|✔|▶|ℹ|✓)\s)|\n# |\s*$)/g
  for (const m of text.matchAll(re)) {
    const name = m[1]!.trim()
    const body = (m[2] ?? "").trim()
    // Skip suite-level rollups that have no assertion body when a child already failed
    if (!body && !/AssertionError|Error|not equal|fail/i.test(name)) continue
    blocks.push(`✖ ${name}\n${body}`.trim())
  }
  return blocks
}

/** TAP: not ok N - name ... (including indented nested subtests). */
function splitTapFailures(text: string): string[] {
  const blocks: string[] = []
  // Allow leading whitespace so nested node:test subtests are segmented separately
  const re = /(?:^|\n)[ \t]*not ok\s+\d+\s+-?\s*([^\n]+)([\s\S]*?)(?=(?:\n[ \t]*(?:ok|not ok)\s+\d+)|\n# tests|\n[ \t]*1\.\.\d+|\s*$)/gi
  for (const m of text.matchAll(re)) {
    const name = m[1]!.trim()
    const body = (m[2] ?? "").trim()
    // Prefer leaf failures (have YAML diagnostic / assertion) over suite rollups that only wrap children
    blocks.push(`not ok ${name}\n${body}`.trim())
  }
  // Drop suite-only rollups when a more specific child failure exists in the same excerpt
  const leaf = blocks.filter(b => /AssertionError|ERR_ASSERTION|expected:|actual:|TypeError|Error:|failureType:/i.test(b))
  // Prefer leaf diagnostics over suite rollups that only wrap children
  return leaf.length ? leaf : blocks
}

function splitVitestJestFailures(text: string): string[] {
  const blocks: string[] = []
  const re = /(?:^|\n)(?:FAIL|●|✕)\s+([^\n]+)([\s\S]*?)(?=(?:\n(?:FAIL|●|✕|PASS|✓)\s)|\nTest Files|\nTests\s|\s*$)/g
  for (const m of text.matchAll(re)) {
    const block = `${m[1]}\n${m[2] ?? ""}`.trim()
    if (block.length > 10) blocks.push(block)
  }
  return blocks
}

function splitPytestFailures(text: string): string[] {
  const blocks: string[] = []
  const re = /(?:^|\n)_{3,}\s*([\w/.:\[\]-]+)\s*_{3,}([\s\S]*?)(?=(?:\n_{3,})|\n={5,}|\n\d+ failed|\s*$)/g
  for (const m of text.matchAll(re)) {
    blocks.push(`${m[1]}\n${m[2] ?? ""}`.trim())
  }
  if (!blocks.length) {
    for (const m of text.matchAll(/FAILED\s+([\w/.:-]+)/g)) {
      blocks.push(`FAILED ${m[1]}`)
    }
  }
  return blocks
}

function nameFromBlock(block: string): { testName: string; suite?: string; file?: string; durationMs?: number } {
  const pytest = block.match(/([\w/.-]+\.py)::([\w.\[\]]+)/)
  if (pytest) return { testName: pytest[2]!, file: pytest[1], suite: pytest[1] }

  const tap = block.match(/^not ok\s+(.+)/m)?.[1]?.trim()
  const failLine = block.match(/^(?:✖|×|FAIL|FAILED|●|✕)\s+(.+)/m)?.[1]?.trim()
    ?? tap
  const duration = failLine?.match(/\((\d+(?:\.\d+)?)\s*m?s\)/i)
  const testName = (failLine ?? "unknown_failure")
    .replace(/\(\d+(?:\.\d+)?\s*m?s\)/i, "")
    .trim()
    .slice(0, 200)
  const fileMatch = block.match(/(\S+\.(?:test|spec)\.\w+)/)
  const suite = testName.includes(">") ? testName.split(">").slice(0, -1).join(">").trim() : undefined
  return {
    testName,
    suite,
    file: fileMatch?.[1],
    durationMs: duration ? Number(duration[1]) : undefined,
  }
}

function dedupeFailures(failures: NormalizedFailure[]): NormalizedFailure[] {
  const bySig = new Map<string, NormalizedFailure>()
  for (const f of failures) {
    const key = f.signature
    const prev = bySig.get(key)
    if (!prev || f.rawExcerpt.length > prev.rawExcerpt.length) bySig.set(key, f)
  }
  // Also collapse near-duplicates that share testName+expected+actual but differ only by duration in name
  const byIdentity = new Map<string, NormalizedFailure>()
  for (const f of bySig.values()) {
    const id = signatureOf([f.testName.replace(/\([\d.]+m?s\)/gi, ""), f.expected ?? "", f.actual ?? "", f.category])
    const prev = byIdentity.get(id)
    if (!prev || (f.stackTrace.length > prev.stackTrace.length)) byIdentity.set(id, { ...f, signature: id })
  }
  return [...byIdentity.values()]
}

export function normalizeTestOutput(
  framework: string,
  command: string,
  stdout: string,
  stderr: string,
  exitCode: number | null,
): NormalizedTestReport {
  const text = `${stdout}\n${stderr}`
  let passed = 0
  let failed = 0
  let skipped = 0
  let segmentation: NormalizedTestReport["segmentation"] = "none"

  const vitestPass = text.match(/Tests\s+(\d+)\s+passed/)
  const vitestFail = text.match(/(\d+)\s+failed/)
  const vitestSkip = text.match(/(\d+)\s+skipped/)
  if (vitestPass) {
    passed = Number(vitestPass[1])
    failed = vitestFail ? Number(vitestFail[1]) : 0
    skipped = vitestSkip ? Number(vitestSkip[1]) : 0
  }
  const pytestPass = text.match(/(\d+) passed/)
  const pytestFail = text.match(/(\d+) failed/)
  const pytestSkip = text.match(/(\d+) skipped/)
  if (!vitestPass && pytestPass) {
    passed = Number(pytestPass[1])
    failed = pytestFail ? Number(pytestFail[1]) : 0
    skipped = pytestSkip ? Number(pytestSkip[1]) : 0
  }
  const nodePass = text.match(/(?:#|ℹ)\s*pass\s+(\d+)/)
  const nodeFail = text.match(/(?:#|ℹ)\s*fail\s+(\d+)/)
  const nodeSkip = text.match(/(?:#|ℹ)\s*skipped\s+(\d+)/)
  const nodeTests = text.match(/(?:#|ℹ)\s*tests\s+(\d+)/)
  if (nodePass) {
    passed = Number(nodePass[1])
    failed = nodeFail ? Number(nodeFail[1]) : (nodeTests ? Math.max(0, Number(nodeTests[1]) - passed) : failed)
    skipped = nodeSkip ? Number(nodeSkip[1]) : skipped
  }
  const tapPlan = text.match(/^ok\s+\d+/m) || text.match(/^not ok\s+\d+/m)
  if (tapPlan && /1\.\.\d+/.test(text)) {
    const oks = [...text.matchAll(/^ok\s+\d+/gm)].length
    const notoks = [...text.matchAll(/^not ok\s+\d+/gm)].length
    if (!nodePass) {
      passed = oks
      failed = notoks
    }
  }

  if (exitCode === 0 && (failed === 0 || nodeFail?.[1] === "0" || /(?:#|ℹ)\s*fail\s+0/.test(text))) {
    return {
      framework,
      command,
      exitCode,
      passed: passed || Number(nodePass?.[1] ?? 0),
      failed: 0,
      skipped,
      failures: [],
      clusters: [],
      summary: `tests passed (${passed || Number(nodePass?.[1] ?? 0)} passed, ${skipped} skipped)`,
      provenance: { stdoutBytes: Buffer.byteLength(stdout), stderrBytes: Buffer.byteLength(stderr) },
      segmentation: "none",
    }
  }

  let rawBlocks: string[] = []
  if (/✖|×/.test(text) && /(?:ℹ|#)\s*(?:fail|pass)/.test(text)) {
    rawBlocks = splitNodeUnicodeFailures(text)
    segmentation = "node_unicode"
  } else if (/^not ok\s+\d+/m.test(text)) {
    rawBlocks = splitTapFailures(text)
    segmentation = "tap"
  } else if (/FAIL\s+|●\s+|✕\s+/.test(text)) {
    rawBlocks = splitVitestJestFailures(text)
    segmentation = "vitest_jest"
  } else if (/FAILED\s+|_\s{3,}.+\.py::/.test(text) || /={5,}\s*FAILURES/.test(text)) {
    rawBlocks = splitPytestFailures(text)
    segmentation = "pytest"
  }

  if (!rawBlocks.length && /(?:✖|×|FAIL|FAILED|AssertionError|not ok)/i.test(text)) {
    // Prefer single AssertionError blocks over dumping the whole suite
    const assertBlocks = [...text.matchAll(/(?:✖|×)\s+[^\n]+\n[\s\S]*?(?=✖|×|ℹ\s*tests|#\s*tests|$)/g)].map(m => m[0]!.trim())
    rawBlocks = assertBlocks.length ? assertBlocks : [text.slice(0, 4000)]
    segmentation = "fallback"
  }

  const failures: NormalizedFailure[] = []
  for (const block of rawBlocks) {
    const { testName, suite, file, durationMs } = nameFromBlock(block)
    if (/^add$|^pass$|^tests?\s*\d*$/i.test(testName) && !/assert|error|fail/i.test(block)) continue
    const stackTrace = extractStack(block)
    const sourceHints = extractSourceHints(stackTrace)
    const { expected, actual, assertion, errorType } = parseExpectedActual(block)
    const category = classifyText(block)
    const primaryFrame = sourceHints.find(h => !/\.(test|spec)\./.test(h.file)) ?? sourceHints[0]
    const signature = signatureOf([
      testName.replace(/\([\d.]+m?s\)/gi, "").trim(),
      category,
      errorType ?? "",
      assertion ?? "",
      primaryFrame?.file ?? file ?? "",
      expected ?? "",
      actual ?? "",
    ])
    failures.push({
      testName,
      suite,
      file: file ?? primaryFrame?.file,
      line: primaryFrame?.line,
      category,
      assertion,
      expected,
      actual,
      errorType,
      stackTrace,
      sourceHints,
      durationMs,
      signature,
      rawExcerpt: block.slice(0, 1500),
    })
  }

  const unique = dedupeFailures(failures)

  if (exitCode !== 0 && unique.length === 0) {
    const category = classifyText(text)
    unique.push({
      testName: "unparsed_suite_failure",
      category,
      stackTrace: extractStack(text).slice(0, 5),
      sourceHints: extractSourceHints(extractStack(text)),
      signature: signatureOf(["unparsed", category, String(exitCode)]),
      rawExcerpt: text.slice(0, 1500),
    })
    if (!failed) failed = 1
  }

  if (!failed && unique.length) failed = unique.length

  const clusterMap = new Map<string, { signature: string; count: number; testNames: string[] }>()
  for (const f of unique) {
    const c = clusterMap.get(f.signature) ?? { signature: f.signature, count: 0, testNames: [] }
    c.count += 1
    if (!c.testNames.includes(f.testName)) c.testNames.push(f.testName)
    clusterMap.set(f.signature, c)
  }

  return {
    framework,
    command,
    exitCode,
    passed,
    failed,
    skipped,
    failures: unique,
    clusters: [...clusterMap.values()],
    summary: exitCode === 0
      ? `tests passed (${passed} passed, ${skipped} skipped)`
      : `tests failed exit=${exitCode} (failed=${failed}, distinct=${unique.length}, clusters=${clusterMap.size})`,
    provenance: { stdoutBytes: Buffer.byteLength(stdout), stderrBytes: Buffer.byteLength(stderr) },
    segmentation,
  }
}
