import { describe, expect, it } from "vitest"
import { fileURLToPath } from "node:url"
import { composeExpressRoutes, extractExpressBindings, scanRepository } from "../src"

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../../fixtures/phase15/${name}`, import.meta.url))

describe("Phase 15 Express route composition", () => {
  it("composes nested router mounts into effective paths", () => {
    const source = `
const app = express()
const apiRouter = express.Router()
const itemsRouter = express.Router()
itemsRouter.get("/:id", getItem)
itemsRouter.post("/", createItem)
apiRouter.use("/items", itemsRouter)
apiRouter.post("/quote", quoteOrder)
app.use("/api", apiRouter)
app.get("/health", health)
`
    const { mounts, bindings } = extractExpressBindings("src/app.js", source)
    const routes = composeExpressRoutes(mounts, bindings)
    const keys = routes.map(r => `${r.method} ${r.path}`)
    expect(keys).toEqual(expect.arrayContaining([
      "GET /api/items/:id",
      "POST /api/items/",
      "POST /api/quote",
      "GET /health",
    ]))
  })

  it("discovers composed routes in nested-api fixture", async () => {
    const model = await scanRepository(fixture("a-nested-api"))
    const keys = model.routes.map(r => `${r.method ?? "ALL"} ${r.path}`)
    expect(keys).toEqual(expect.arrayContaining([
      "GET /api/items/:id",
      "POST /api/quote",
      "GET /health",
    ]))
    const quote = model.routes.find(r => r.path === "/api/quote" && r.method === "POST")
    expect(quote?.file).toMatch(/app\.js/)
    expect(quote?.line).toBeGreaterThan(0)
  })

  it("does not invent root paths for unmounted routers", () => {
    const source = `orphanRouter.get("/secret", h)`
    const { mounts, bindings } = extractExpressBindings("x.js", source)
    const routes = composeExpressRoutes(mounts, bindings)
    expect(routes.find(r => r.path === "/secret")).toBeUndefined()
  })
})
