// Differential oracle for the Workshop Billing API: black-box HTTP probes, no UTA code.
//
//   import { probeBilling } from "./api-workshop-billing.mjs"
//   const report = await probeBilling("http://127.0.0.1:PORT")
//
// or, against a running server:  node api-workshop-billing.mjs http://127.0.0.1:PORT
//
// `reference` lists the documented behaviours every healthy build must show. `defects` records,
// for each labelled defect, what the build under test did: "reference", "deviant" or "other".
import { fileURLToPath } from "node:url"

async function call(baseUrl, method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  return { status: response.status, json, text }
}

const quote = (baseUrl, extra = {}) => call(baseUrl, "POST", "/api/quotes", { subtotal: 100, tax: 10, discountPercent: 10, ...extra })
const newOrder = baseUrl => call(baseUrl, "POST", "/api/orders", { customerId: "c1", lines: [{ partId: "p2", quantity: 4 }] })

/** The documented behaviours; `dependsOn` names the defects whose edit would break the check. */
function referenceChecks(baseUrl) {
  return [
    { id: "quote-ok", dependsOn: ["billing-quote-total-ignores-discount"], run: async () => (await quote(baseUrl)).json?.total === 100 && (await quote(baseUrl)).json?.discount === 10 },
    { id: "quote-rounds-to-cents", dependsOn: ["billing-quote-total-ignores-discount"], run: async () => (await quote(baseUrl, { subtotal: 19.99, tax: 1.6, discountPercent: 7.5 })).json?.total === 20.09 },
    { id: "quote-cap", dependsOn: [], run: async () => (await quote(baseUrl, { discountPercent: 150 })).status === 400 },
    { id: "quote-required", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/quotes", {})).status === 400 },
    { id: "quote-negative", dependsOn: [], run: async () => (await quote(baseUrl, { subtotal: -1 })).status === 400 },
    { id: "parts-list", dependsOn: [], run: async () => Array.isArray((await call(baseUrl, "GET", "/api/parts")).json) && (await call(baseUrl, "GET", "/api/parts")).json.length === 5 },
    { id: "parts-filter", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/parts?name=hinge")).json?.length === 1 },
    { id: "parts-create", dependsOn: ["billing-part-negative-price-accepted"], run: async () => (await call(baseUrl, "POST", "/api/parts", { name: "Probe shelf pin", unitPrice: 0.25, stock: 500 })).status === 201 },
    { id: "parts-duplicate", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/parts", { name: "probe shelf pin", unitPrice: 1, stock: 1 })).status === 409 },
    { id: "parts-bad-stock", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/parts", { name: "Probe bracket", unitPrice: 1, stock: -1 })).status === 400 },
    { id: "parts-missing-name", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/parts", { unitPrice: 1, stock: 1 })).status === 400 },
    { id: "parts-update", dependsOn: [], run: async () => (await call(baseUrl, "PUT", "/api/parts/p1", { stock: 10 })).json?.stock === 10 },
    { id: "parts-update-unknown", dependsOn: [], run: async () => (await call(baseUrl, "PUT", "/api/parts/p999999", { stock: 1 })).status === 404 },
    { id: "customers-list", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/customers")).json?.length === 3 },
    { id: "customers-create", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/customers", { name: "Probe Cafe", email: "orders@probecafe.example" })).status === 201 },
    { id: "customers-duplicate", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/customers", { name: "Another", email: "Mira.Haddad@Example.org" })).status === 409 },
    { id: "customers-bad-email", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/customers", { name: "No Address", email: "not-an-address" })).status === 400 },
    { id: "customers-get", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/customers/c2")).json?.name === "Mira Haddad" },
    { id: "customers-unknown", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/customers/c999999")).status === 404 },
    { id: "orders-list", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/orders")).json?.length === 2 },
    { id: "orders-filter", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/orders?status=new")).json?.length === 1 },
    { id: "orders-create", dependsOn: ["billing-order-not-persisted"], run: async () => { const r = await newOrder(baseUrl); return r.status === 201 && r.json?.subtotal === 25 && r.json?.tax === 2 && r.json?.total === 27 } },
    { id: "orders-unknown-customer", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders", { customerId: "c999999", lines: [] })).status === 400 },
    { id: "orders-empty-lines", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders", { customerId: "c1", lines: [] })).status === 400 },
    { id: "orders-unknown-part", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders", { customerId: "c1", lines: [{ partId: "p999999", quantity: 1 }] })).status === 400 },
    { id: "orders-zero-quantity", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders", { customerId: "c1", lines: [{ partId: "p1", quantity: 0 }] })).status === 400 },
    { id: "orders-get", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/orders/o2")).json?.id === "o2" },
    { id: "orders-ship-twice", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders/o1/ship")).status === 409 },
    { id: "orders-ship-unknown", dependsOn: [], run: async () => (await call(baseUrl, "POST", "/api/orders/o999999/ship")).status === 404 },
    { id: "route-unknown", dependsOn: [], run: async () => (await call(baseUrl, "GET", "/api/nope")).status === 404 },
  ]
}

/** One probe per labelled defect. Each returns what it saw and which behaviour that is. */
function defectProbes(baseUrl) {
  return [
    {
      defectId: "billing-quote-total-ignores-discount",
      run: async () => {
        const { status, json } = await quote(baseUrl)
        return { observation: `POST /api/quotes 100+10, 10% off -> ${status} total=${json?.total}`, verdict: json?.total === 100 ? "reference" : json?.total === 110 ? "deviant" : "other" }
      },
    },
    {
      defectId: "billing-part-negative-price-accepted",
      run: async () => {
        const { status } = await call(baseUrl, "POST", "/api/parts", { name: "Probe dowel", unitPrice: -3, stock: 1 })
        return { observation: `POST /api/parts unitPrice -3 -> ${status}`, verdict: status === 400 ? "reference" : status === 201 ? "deviant" : "other" }
      },
    },
    {
      defectId: "billing-unknown-order-server-error",
      run: async () => {
        const { status } = await call(baseUrl, "GET", "/api/orders/o999999")
        return { observation: `GET /api/orders/o999999 -> ${status}`, verdict: status === 404 ? "reference" : status === 500 ? "deviant" : "other" }
      },
    },
    {
      defectId: "billing-ship-leaves-status-new",
      run: async () => {
        const shipped = await call(baseUrl, "POST", "/api/orders/o2/ship")
        const after = await call(baseUrl, "GET", "/api/orders/o2")
        const status = after.json?.status
        return { observation: `POST /api/orders/o2/ship ${shipped.status}; GET /api/orders/o2 ${after.status} status=${status}`, verdict: status === "shipped" ? "reference" : status === "new" ? "deviant" : "other" }
      },
    },
    {
      defectId: "billing-order-not-persisted",
      run: async () => {
        const created = await newOrder(baseUrl)
        const id = created.json?.id
        const after = await call(baseUrl, "GET", `/api/orders/${id}`)
        return { observation: `create ${created.status} ${id}; GET ${after.status}`, verdict: created.status === 201 && after.status === 200 ? "reference" : created.status === 201 && after.status === 404 ? "deviant" : "other" }
      },
    },
  ]
}

export async function probeBilling(baseUrl) {
  const reference = []
  for (const check of referenceChecks(baseUrl)) {
    try {
      reference.push({ id: check.id, dependsOn: check.dependsOn, ok: Boolean(await check.run()) })
    } catch (error) {
      reference.push({ id: check.id, dependsOn: check.dependsOn, ok: false, error: String(error?.message ?? error) })
    }
  }
  const defects = {}
  for (const probe of defectProbes(baseUrl)) {
    try {
      defects[probe.defectId] = await probe.run()
    } catch (error) {
      defects[probe.defectId] = { observation: `probe threw: ${String(error?.message ?? error)}`, verdict: "other" }
    }
  }
  return { applicationId: "api-workshop-billing", baseUrl, reference, defects }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2]) {
  const report = await probeBilling(process.argv[2].replace(/\/$/, ""))
  console.log(JSON.stringify(report, null, 2))
}
