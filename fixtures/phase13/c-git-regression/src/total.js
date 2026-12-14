/** Regression: shipping applied twice. */
export function orderTotal(subtotal, shipping) {
  return subtotal + shipping + shipping
}
