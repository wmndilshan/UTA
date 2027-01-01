import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"
import { z } from "zod"
import { rankText } from "@uta/tools"

/** The Claude plugin's skills are also UTA's own playbooks: one text, two readers. */
const BUILT_IN = fileURLToPath(new URL("../../../plugins/uta/skills", import.meta.url))

const Header = z.object({ name: z.string().min(1), description: z.string().min(1) })

export interface Playbook {
  name: string
  description: string
  body: string
  /** Names linked as [[name]] in the text. */
  related: string[]
}

/** Reads every `<dir>/<name>/SKILL.md`. A project's playbook replaces a built-in one of the same name. */
export function loadPlaybooks(projectDir: string): Playbook[] {
  const found = new Map<string, Playbook>()
  for (const dir of [BUILT_IN, projectDir]) {
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name, "SKILL.md")
      if (!entry.isDirectory() || !existsSync(file)) continue
      const [, header, body] = readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/) ?? []
      const parsed = Header.safeParse(header === undefined ? undefined : parse(header))
      if (!parsed.success) throw new Error(`${file} needs a "name" and a "description" between --- lines at the top`)
      const related = [...new Set([...body!.matchAll(/\[\[([^\]]+)\]\]/g)].map(link => link[1]!))]
      found.set(parsed.data.name, { ...parsed.data, body: body!.trim(), related })
    }
  }
  return [...found.values()]
}

/** The playbooks that fit a task, each with the ones it leads to. */
export function findPlaybooks(playbooks: Playbook[], query: string, limit = 3): Omit<Playbook, "body">[] {
  const docs = playbooks.map(playbook => ({ id: playbook.name, title: `${playbook.name} ${playbook.description}`, body: playbook.body, playbook }))
  return rankText(docs, query).slice(0, limit).map(({ playbook: { name, description, related } }) => ({ name, description, related }))
}
