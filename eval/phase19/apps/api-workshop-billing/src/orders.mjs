// /api/orders — a customer's order for parts, priced from the part list at the time of ordering.
import { badRequest, conflict, createRouter, notFound } from "./router.mjs"
import { data, nextId, round2, save, today } from "./store.mjs"

export const apiOrders = createRouter()

function price(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw badRequest("lines must contain at least one partId and quantity")
  let subtotal = 0
  for (const line of lines) {
    const part = data().parts.find(candidate => candidate.id === line?.partId)
    if (!part) throw badRequest(`Unknown partId "${line?.partId}"`)
    if (!Number.isInteger(line.quantity) || line.quantity < 1) throw badRequest("Each line quantity must be a whole number of at least 1")
    subtotal += part.unitPrice * line.quantity
  }
  subtotal = round2(subtotal)
  const tax = round2(subtotal * data().taxRate)
  return { subtotal, tax, discount: 0, total: round2(subtotal + tax) }
}

apiOrders.get("/orders", async (req, res) => {
  const status = String(req.query.status ?? "")
  const orders = data().orders
  res.json(200, status ? orders.filter(order => order.status === status) : orders)
})

apiOrders.post("/orders", async (req, res) => {
  const body = await req.json()
  const customer = data().customers.find(candidate => candidate.id === body.customerId)
  if (!customer) throw badRequest("customerId must name an existing customer")
  const totals = price(body.lines)
  const order = { id: nextId(data().orders, "o"), customerId: customer.id, lines: body.lines, status: "new", placedOn: today(), shippedOn: null, ...totals }
  data().orders.push(order)
  save()
  res.json(201, order)
})

apiOrders.get("/orders/:id", async (req, res) => {
  const found = data().orders.find(candidate => candidate.id === req.params.id)
  if (!found) throw notFound("Order")
  res.json(200, found)
})

apiOrders.post("/orders/:id/ship", async (req, res) => {
  const order = data().orders.find(candidate => candidate.id === req.params.id)
  if (!order) throw notFound("Order")
  if (order.status !== "new") throw conflict(`Order ${order.id} has already been ${order.status}`)
  order.status = "shipped"
  order.shippedOn = today()
  save()
  res.json(200, order)
})
