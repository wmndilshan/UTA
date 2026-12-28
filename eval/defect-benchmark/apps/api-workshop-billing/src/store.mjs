// File-backed store for the billing service. Seeded once; every change is written through.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.WB_DATA ?? join(HERE, "..", "data")
const STORE_FILE = join(DATA_DIR, "store.json")

export const today = () => new Date().toISOString().slice(0, 10)
export const round2 = value => Math.round(value * 100) / 100

let state = null

export function load() {
  if (existsSync(STORE_FILE)) {
    state = JSON.parse(readFileSync(STORE_FILE, "utf8"))
    return
  }
  state = {
    taxRate: 0.08,
    customers: [
      { id: "c1", name: "Harbor Joinery", email: "accounts@harborjoinery.example", terms: "net30" },
      { id: "c2", name: "Mira Haddad", email: "mira.haddad@example.org", terms: "prepay" },
      { id: "c3", name: "Northgate School", email: "office@northgate.example.edu", terms: "net30" },
    ],
    parts: [
      { id: "p1", name: "Birch ply 18mm (sheet)", unitPrice: 42.5, stock: 40 },
      { id: "p2", name: "Wood screws 4x40 (box of 200)", unitPrice: 6.25, stock: 120 },
      { id: "p3", name: "Hinge 40mm brass", unitPrice: 3.6, stock: 300 },
      { id: "p4", name: "Cabinet handle 128mm", unitPrice: 5.75, stock: 80 },
      { id: "p5", name: "Matt lacquer 1L", unitPrice: 14.9, stock: 25 },
    ],
    orders: [
      { id: "o1", customerId: "c1", lines: [{ partId: "p1", quantity: 4 }], status: "shipped", placedOn: "2025-01-08", shippedOn: "2025-01-11", subtotal: 170, tax: 13.6, discount: 0, total: 183.6 },
      { id: "o2", customerId: "c3", lines: [{ partId: "p3", quantity: 50 }, { partId: "p4", quantity: 20 }], status: "new", placedOn: "2025-01-09", shippedOn: null, subtotal: 296, tax: 23.68, discount: 0, total: 319.68 },
    ],
  }
  save()
}

export function save() {
  mkdirSync(DATA_DIR, { recursive: true })
  const temporary = `${STORE_FILE}.tmp`
  writeFileSync(temporary, JSON.stringify(state, null, 2))
  renameSync(temporary, STORE_FILE)
}

export function data() {
  if (!state) throw new Error("store not loaded")
  return state
}

export function nextId(collection, prefix) {
  const highest = collection.map(record => Number(record.id.slice(1)) || 0).reduce((max, value) => Math.max(max, value), 0)
  return `${prefix}${highest + 1}`
}
