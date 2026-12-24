#!/usr/bin/env node
// Workshop Billing API: quotes, parts, customers and orders for a joinery workshop.
// Node 18 or newer, no dependencies.
//
//   WB_PORT            port to listen on (0 picks a free one)     default 4290
//   WB_DATA            directory for store.json                  default ./data
//   WB_LATENCY_MS      artificial delay on every response         default 80
//   WB_PRINT_PORT=1    prints "WB_PORT=<port>" once listening
import { createServer } from "node:http"
import { createApp } from "./src/router.mjs"
import { load } from "./src/store.mjs"
import { apiQuotes } from "./src/quotes.mjs"
import { apiParts } from "./src/parts.mjs"
import { apiOrders } from "./src/orders.mjs"
import { apiCustomers } from "./src/customers.mjs"

const PORT = Number(process.env.WB_PORT ?? 4290)
const HOST = process.env.HOST ?? "127.0.0.1"
const LATENCY_MS = Number(process.env.WB_LATENCY_MS ?? 80)

const app = createApp()
app.use("/api", apiQuotes)
app.use("/api", apiParts)
app.use("/api", apiOrders)
app.use("/api", apiCustomers)

load()

createServer((request, response) => {
  setTimeout(() => app.handle(request, response), LATENCY_MS)
}).listen(PORT, HOST, function () {
  if (process.env.WB_PRINT_PORT === "1") console.log(`WB_PORT=${this.address().port}`)
  console.log(`Workshop Billing API listening on http://${HOST}:${this.address().port}`)
})
