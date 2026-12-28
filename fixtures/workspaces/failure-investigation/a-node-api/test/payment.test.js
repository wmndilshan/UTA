import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { calcPayment } from "../src/payment.js"

describe("calcPayment", () => {
  it("returns amount when tax is zero", () => {
    assert.equal(calcPayment(100, 0), 100)
  })

  it("applies tax once for 10%", () => {
    // Expected: 110. Fixture intentionally fails (double tax → 120).
    assert.equal(calcPayment(100, 0.1), 110)
  })
})
