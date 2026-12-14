import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ArtifactRef, ArtifactStore } from "@uta/core"

/** Stores a run's files under `<runDir>/artifacts`, with checksums (≈ iOS FileArtifactStore). */
export class FileArtifactStore implements ArtifactStore {
  readonly dir: string
  readonly saved: ArtifactRef[] = []

  constructor(runDir: string) {
    this.dir = join(runDir, "artifacts")
    mkdirSync(this.dir, { recursive: true })
  }

  pathFor(name: string): string {
    return join(this.dir, sanitize(name))
  }

  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    const path = this.pathFor(name)
    writeFileSync(path, data)
    const ref: ArtifactRef = { id: randomUUID().slice(0, 8), kind, path, sha256: createHash("sha256").update(data).digest("hex") }
    this.saved.push(ref)
    return ref
  }
}

function sanitize(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120)
}
