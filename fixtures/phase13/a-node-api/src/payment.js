/** Deliberate functional defect: tax is added twice when rate > 0. */
export function calcPayment(amount, taxRate) {
  if (!Number.isFinite(amount) || !Number.isFinite(taxRate)) throw new Error("invalid input")
  const tax = amount * taxRate
  // BUG: double-applies tax for positive rates
  return taxRate > 0 ? amount + tax + tax : amount
}

export const authRoutes = [
  { method: "GET", path: "/auth/github" },
  // suspicious typo route kept for discovery exercises
  { method: "GET", path: "/auth/gitub" },
]
// dirty note
