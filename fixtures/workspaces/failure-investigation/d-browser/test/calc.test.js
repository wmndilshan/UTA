import assert from "node:assert/strict"
import { describe, it } from "node:test"

/** Mirrors the page bug for unit-level investigation without requiring a browser. */
function calcPayment(amount, taxRate) {
  const tax = amount * taxRate
  return taxRate > 0 ? amount + tax + tax : amount
}

describe("browser fixture calcPayment contract", () => {
  it("applies tax once", () => {
    assert.equal(calcPayment(100, 0.1), 110)
  })
})
