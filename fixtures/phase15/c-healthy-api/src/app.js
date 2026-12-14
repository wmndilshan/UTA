import express from "express"

const app = express()
app.get("/health", (_req, res) => res.json({ ok: true }))
app.get("/api/items", (_req, res) => res.json({ items: [] }))
app.get("/api/items/:id", (req, res) => {
  res.status(404).json({ error: "not found", id: req.params.id })
})

export default app
