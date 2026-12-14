import assert from "node:assert/strict"
import { describe, it } from "node:test"

const base = process.env.SMOKE_BASE ?? "http://127.0.0.1:4582"

describe("fixture-d smoke", () => {
  it("health responds", async () => {
    const res = await fetch(`${base}/health`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
  })
})
