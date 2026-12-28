import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * A benchmark only measures the agent if the agent cannot see its labels. The labels live in
 * `fixtures/*ground_truth_defects.json` and are read by two opt-in benchmarks after their
 * discovery steps have finished. These checks keep that boundary intact.
 */

const ROOT = resolve(__dirname, "../../..")
const BENCHMARK_DIR = resolve(ROOT, "packages/adapter-web/test")
const DISCOVERY_HELPERS = ["benchmarkApps.ts", "holdoutApps.ts"]
const GROUND_TRUTH_BENCHMARKS = ["seededGroundTruth.benchmark.test.ts", "holdoutGroundTruth.benchmark.test.ts"]

/** Every production `.ts` file in the `src` directory of each package and each app. */
function productionSources(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [])
  const sourceRoots = (group: string) =>
    readdirSync(resolve(ROOT, group), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => resolve(ROOT, group, entry.name, "src"))
      .filter(existsSync)
  return ["packages", "apps"].flatMap(group => sourceRoots(group).flatMap(walk))
}

describe("benchmark ground truth stays out of the agent's reach", () => {
  it("covers the production sources", () => {
    const sources = productionSources().map(path => relative(ROOT, path).replace(/\\/g, "/"))
    // Guards the guard: an empty or partial scan must not pass the test below.
    expect(sources).toContain("packages/adapter-web/src/index.ts")
    expect(sources).toContain("packages/control-plane/src/index.ts")
    expect(sources.length).toBeGreaterThan(50)
  })

  it("no production module refers to ground truth", () => {
    const offenders = productionSources()
      .filter(path => /ground[_-]?truth/i.test(readFileSync(path, "utf-8")))
      .map(path => relative(ROOT, path).replace(/\\/g, "/"))
    expect(offenders).toEqual([])
  })

  it("the discovery and exploration steps never name or load the labels", () => {
    for (const helper of DISCOVERY_HELPERS) {
      const source = readFileSync(resolve(BENCHMARK_DIR, helper), "utf-8")
      expect(source, `${helper} names the ground truth`).not.toMatch(/ground_?truth/i)
      expect(source, `${helper} reads a JSON file`).not.toMatch(/\.json/)
    }
  })

  it("the benchmarks read the labels only after every discovery has finished", () => {
    for (const benchmark of GROUND_TRUTH_BENCHMARKS) {
      const source = readFileSync(resolve(BENCHMARK_DIR, benchmark), "utf-8")
      const discoveries = [...source.matchAll(/await (?:discover|explore)\w+\(/g)].map(match => match.index ?? -1)
      const labelRead = source.search(/readFileSync\(GROUND_TRUTH_PATH/)
      expect(discoveries.length, `${benchmark} runs no discovery`).toBeGreaterThan(0)
      expect(labelRead, `${benchmark} never reads its labels`).toBeGreaterThan(-1)
      expect(labelRead, `${benchmark} reads its labels before discovery has finished`)
        .toBeGreaterThan(Math.max(...discoveries))
    }
  })
})
