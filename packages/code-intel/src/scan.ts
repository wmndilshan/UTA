import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, posix, relative, resolve } from "node:path"
import { extractAndroidXml, extractJava, extractKotlin, parseManifest, parseStrings } from "./extract/android"
import { extractSwift } from "./extract/ios"
import { extractWeb } from "./extract/web"
import { composeExpressRoutes, extractExpressBindings } from "./extract/expressCompose"
import { AppModel, type FileFacts } from "./model"
import { grammarAvailable } from "./treeSitter"

const IGNORED_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "out", "coverage", ".gradle", ".idea", "Pods",
  "DerivedData", ".dart_tool", ".expo", ".turbo", "vendor", "target", ".runs", "__snapshots__",
  // Local harness/scripts are not production routes; including them pollutes smoke generation.
  "scripts",
])
const MAX_FILE_BYTES = 512 * 1024
const TEST_FILE = /(\.|_|\/)(test|spec|stories)\.[jt]sx?$|\/__tests__\/|\/androidTest\/|\/test\/|Tests?\.(kt|java|swift)$|smoke-test[-_]/

export interface ScanOptions {
  /** Only these files (relative to root); used for incremental impact scans. */
  files?: string[]
  maxFiles?: number
}

export function listSourceFiles(root: string, maxFiles = 20_000): string[] {
  const out: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= maxFiles) return
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) visit(join(dir, entry.name))
      } else if (/\.(tsx?|jsx?|mjs|kt|java|swift|xml)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        // Forward slashes on every host: models, route matchers and impact paths are POSIX-style.
        out.push(relative(root, join(dir, entry.name)).replace(/\\/g, "/"))
      }
    }
  }
  visit(root)
  return out.sort()
}

/**
 * Builds the AppModel: screens, routes, test ids, forms and navigation edges for every
 * platform found in the repository (≈ iOS RepoKnowledge, but tree-sitter based and
 * cross-language).
 */
export async function scanRepository(rootInput: string, options: ScanOptions = {}): Promise<AppModel> {
  const root = resolve(rootInput)
  const files = options.files ?? listSourceFiles(root, options.maxFiles)
  const nextApp = isNextRepository(root, files)
  const model: AppModel = {
    root, platforms: [], screens: [], routes: [], elements: [], forms: [], navEdges: [], declarations: {}, references: {}, skipped: [],
  }

  const strings: Record<string, string> = {}
  for (const file of files.filter(file => /\/res\/values[^/]*\/strings\.xml$/.test(file))) Object.assign(strings, parseStrings(readFileSync(join(root, file), "utf8")))

  const imports: Record<string, string[]> = {}
  const allMounts: ReturnType<typeof extractExpressBindings>["mounts"] = []
  const allBindings: ReturnType<typeof extractExpressBindings>["bindings"] = []
  for (const file of files) {
    const abs = join(root, file)
    let source: string
    try {
      if (statSync(abs).size > MAX_FILE_BYTES) {
        model.skipped.push({ file, reason: "larger than 512KB" })
        continue
      }
      source = readFileSync(abs, "utf8")
    } catch (error) {
      model.skipped.push({ file, reason: String(error) })
      continue
    }

    let facts: FileFacts | undefined
    try {
      if (file.endsWith("AndroidManifest.xml")) {
        const manifest = parseManifest(source)
        model.android = {
          packageName: model.android?.packageName ?? manifest.packageName,
          launcherActivity: model.android?.launcherActivity ?? manifest.launcherActivity,
          activities: [...(model.android?.activities ?? []), ...manifest.activities],
          deepLinks: [...(model.android?.deepLinks ?? []), ...manifest.deepLinks],
        }
      } else if (file.endsWith(".xml")) {
        if (/\/res\/(layout|navigation)[^/]*\//.test(file)) facts = extractAndroidXml(file, source, strings)
      } else if (TEST_FILE.test(`/${file}`)) {
        continue
      } else if (/\.(tsx?|jsx?|mjs)$/.test(file)) {
        facts = await extractWeb(file, source, { fileRoutes: nextApp })
        const express = extractExpressBindings(file, source)
        allMounts.push(...express.mounts)
        allBindings.push(...express.bindings)
      } else if (file.endsWith(".kt")) {
        facts = await extractKotlin(file, source)
      } else if (file.endsWith(".java")) {
        facts = await extractJava(file, source)
      } else if (file.endsWith(".swift")) {
        if (!grammarAvailable("swift")) {
          model.skipped.push({ file, reason: "swift grammar needs `node --liftoff-only` on this Node version" })
          continue
        }
        facts = await extractSwift(file, source)
      }
    } catch (error) {
      model.skipped.push({ file, reason: `parse failed: ${String(error).slice(0, 200)}` })
      continue
    }
    if (!facts) continue
    model.screens.push(...facts.screens)
    model.routes.push(...facts.routes)
    model.elements.push(...facts.elements)
    model.forms.push(...facts.forms)
    model.navEdges.push(...facts.navEdges)
    if (facts.declarations.length) model.declarations[file] = [...new Set(facts.declarations)]
    if (facts.imports.length) imports[file] = facts.imports
  }

  model.references = resolveReferences(files, imports, model.declarations)
  // compose Express mount prefixes into effective HTTP routes
  if (allMounts.length || allBindings.length) {
    model.routes = composeExpressRoutes(allMounts, allBindings, model.routes)
  }
  const platforms = new Set([...model.screens, ...model.routes, ...model.elements].map(item => item.platform))
  if (model.android) platforms.add("android")
  model.platforms = [...platforms]
  model.routes = dedupe(model.routes, route => `${route.platform}|${route.method ?? "NAV"}|${route.path}`)
  model.elements = dedupe(model.elements, element => `${element.platform}|${element.screen}|${element.testId}|${element.label}`)
  return AppModel.parse(model)
}

/** Next.js projects get file-system routes; other React apps (Vite, CRA) keep them as components. */
function isNextRepository(root: string, files: string[]): boolean {
  if (files.some(file => /(?:^|\/)app\/(?:.*\/)?page\.[jt]sx?$/.test(file))) return true
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    if (pkg.dependencies?.next !== undefined || pkg.devDependencies?.next !== undefined) return true
  } catch {
    // no readable package.json: rely on discovered files only
  }
  return false
}

function dedupe<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>()
  for (const item of items) if (!seen.has(key(item))) seen.set(key(item), item)
  return [...seen.values()]
}

/** file → files it depends on. Relative JS/TS imports resolve by path; JVM/Swift imports by declared symbol. */
function resolveReferences(files: string[], imports: Record<string, string[]>, declarations: Record<string, string[]>): Record<string, string[]> {
  const fileSet = new Set(files)
  const bySymbol = new Map<string, string[]>()
  for (const [file, symbols] of Object.entries(declarations)) for (const symbol of symbols) bySymbol.set(symbol, [...(bySymbol.get(symbol) ?? []), file])
  const references: Record<string, string[]> = {}
  for (const [file, specs] of Object.entries(imports)) {
    const targets = new Set<string>()
    for (const spec of specs) {
      if (spec.startsWith(".")) {
        const base = posix.join(posix.dirname(file), spec)
        const candidates = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js"].map(ext => base + ext)
        const hit = candidates.find(candidate => fileSet.has(candidate))
        if (hit) targets.add(hit)
      } else {
        const symbol = spec.split(".").pop() ?? spec
        for (const target of bySymbol.get(symbol) ?? []) if (target !== file) targets.add(target)
      }
    }
    if (targets.size) references[file] = [...targets]
  }
  return references
}
