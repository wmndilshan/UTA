/**
 * Express-shaped route map for source discovery (Phase 15 nested routers).
 * Runtime is served by server.mjs (plain http) implementing the same contracts.
 */
import express from "express"
import { getItem, createItem, quoteOrder, listItems } from "./handlers.js"

const app = express()
const itemsRouter = express.Router()
const apiRouter = express.Router()

itemsRouter.get("/", listItems)
itemsRouter.get("/:id", getItem)
itemsRouter.post("/", createItem)

apiRouter.use("/items", itemsRouter)
apiRouter.post("/quote", quoteOrder)

app.use("/api", apiRouter)
app.get("/health", (_req, res) => res.json({ ok: true }))

export default app
