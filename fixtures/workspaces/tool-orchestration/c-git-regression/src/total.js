/** Baseline-correct payment total. */
export function orderTotal(subtotal, shipping) {
  return subtotal + shipping
}
