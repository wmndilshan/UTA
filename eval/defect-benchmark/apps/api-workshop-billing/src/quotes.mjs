// POST /api/quotes — price a job from a subtotal, a tax amount and a discount percentage.
import { badRequest, createRouter } from "./router.mjs"
import { round2 } from "./store.mjs"

export const apiQuotes = createRouter()

apiQuotes.post("/quotes", async (req, res) => {
  const body = await req.json()
  const { subtotal, tax, discountPercent } = body

  if (typeof subtotal !== "number" || Number.isNaN(subtotal) || subtotal < 0) throw badRequest("subtotal must be a number of 0 or more")
  if (typeof tax !== "number" || Number.isNaN(tax) || tax < 0) throw badRequest("tax must be a number of 0 or more")
  if (typeof discountPercent !== "number" || Number.isNaN(discountPercent) || discountPercent < 0) {
    throw badRequest("discountPercent must be a number of 0 or more")
  }
  if (discountPercent > 100) throw badRequest("discountPercent cannot exceed 100")

  const discount = round2((subtotal * discountPercent) / 100)
  const total = round2(subtotal + tax - discount)
  res.json(200, { subtotal, tax, discountPercent, discount, total })
})
