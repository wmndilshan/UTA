import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { REPO_ROOT } from "./variants"

/** One digest over every production `.ts` file in the `src` directory of each UTA package and app. */
export function utaSourceTreeDigest(): string {
  const hash = createHash("sha256")
  for (const path of productionSourceFiles()) hash.update(`${path.slice(REPO_ROOT.length)}\n`).update(createHash("sha256").update(readFileSync(path)).digest("hex")).update("\n")
  return hash.digest("hex")
}

function productionSourceFiles(): string[] {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, out)
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(full)
    }
    return out
  }
  const files = ["packages", "apps"].flatMap(group =>
    readdirSync(join(REPO_ROOT, group), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(REPO_ROOT, group, entry.name, "src"))
      .filter(dir => existsSync(dir))
      .flatMap(dir => walk(dir)),
  )
  return files.sort()
}
