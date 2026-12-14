/** Baseline-correct payment total (overwritten in regression commit by setup script). */
export function orderTotal(subtotal, shipping) {
  return subtotal + shipping
}
