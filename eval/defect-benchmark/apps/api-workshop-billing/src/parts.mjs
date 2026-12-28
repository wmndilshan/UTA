// /api/parts — the priced parts a job can use.
import { badRequest, conflict, createRouter, notFound } from "./router.mjs"
import { data, nextId, round2, save } from "./store.mjs"

export const apiParts = createRouter()

apiParts.get("/parts", async (req, res) => {
  const parts = data().parts
  const term = String(req.query.name ?? "").toLowerCase()
  res.json(200, term ? parts.filter(part => part.name.toLowerCase().includes(term)) : parts)
})

apiParts.post("/parts", async (req, res) => {
  const body = await req.json()
  const name = typeof body.name === "string" ? body.name.trim() : ""
  const unitPrice = body.unitPrice
  const stock = body.stock

  if (name.length === 0 || name.length > 80) throw badRequest("name must be 1 to 80 characters")
  if (data().parts.some(part => part.name.toLowerCase() === name.toLowerCase())) throw conflict("A part with this name already exists")
  if (typeof unitPrice !== "number" || Number.isNaN(unitPrice) || unitPrice < 0) {
    throw badRequest("unitPrice must be a number of 0 or more")
  }
  if (!Number.isInteger(stock) || stock < 0) throw badRequest("stock must be a whole number of 0 or more")

  const part = { id: nextId(data().parts, "p"), name, unitPrice: round2(unitPrice), stock }
  data().parts.push(part)
  save()
  res.json(201, part)
})

apiParts.put("/parts/:id", async (req, res) => {
  const part = data().parts.find(candidate => candidate.id === req.params.id)
  if (!part) throw notFound("Part")
  const body = await req.json()
  if (typeof body.unitPrice === "number" && body.unitPrice >= 0) part.unitPrice = round2(body.unitPrice)
  if (Number.isInteger(body.stock) && body.stock >= 0) part.stock = body.stock
  save()
  res.json(200, part)
})
