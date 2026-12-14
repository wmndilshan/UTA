import express from "express"
const app = express()
app.get("/health", (_req, res) => res.json({ ok: true }))
app.get("/api/items", (_req, res) => res.json({ items: [] }))
app.post("/api/items", (_req, res) => res.status(201).json({ id: "x" }))
app.patch("/api/items/:id", (_req, res) => res.json({ id: "1" }))
export default app
