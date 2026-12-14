import express, { Router } from "express"

const app = express()
const router = Router()

app.get("/", (_req, res) => {
  res.json({ message: "server is up" })
})

app.get("/auth/login", (_req, res) => {
  res.status(401).json({ error: "Authentication failed" })
})

app.get("/auth/github", (_req, res) => {
  res.redirect("/auth/login")
})

app.post("/chats", (_req, res) => {
  res.json({ ok: true })
})

app.get("/chats", (_req, res) => {
  res.json({ items: [] })
})

router.post("/upload", (_req, res) => {
  res.json({ uploaded: true })
})

app.use(router)

export { app }
