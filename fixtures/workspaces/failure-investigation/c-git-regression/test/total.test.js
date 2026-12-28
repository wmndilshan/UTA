import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { orderTotal } from "../src/total.js"

describe("orderTotal", () => {
  it("adds shipping once", () => {
    assert.equal(orderTotal(50, 5), 55)
  })
})
