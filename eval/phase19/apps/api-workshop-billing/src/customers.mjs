// /api/customers — the workshops and schools that order parts.
import { badRequest, conflict, createRouter, notFound } from "./router.mjs"
import { data, nextId, save } from "./store.mjs"

export const apiCustomers = createRouter()

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

apiCustomers.get("/customers", async (req, res) => {
  res.json(200, data().customers)
})

apiCustomers.post("/customers", async (req, res) => {
  const body = await req.json()
  const name = typeof body.name === "string" ? body.name.trim() : ""
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : ""

  if (name.length === 0 || name.length > 80) throw badRequest("name must be 1 to 80 characters")
  if (!EMAIL_FORMAT.test(email)) throw badRequest("email must be a valid address")
  if (data().customers.some(customer => customer.email === email)) throw conflict("A customer with this email already exists")

  const customer = { id: nextId(data().customers, "c"), name, email, terms: typeof body.terms === "string" ? body.terms : "net30" }
  data().customers.push(customer)
  save()
  res.json(201, customer)
})

apiCustomers.get("/customers/:id", async (req, res) => {
  const customer = data().customers.find(candidate => candidate.id === req.params.id)
  if (!customer) throw notFound("Customer")
  res.json(200, customer)
})
