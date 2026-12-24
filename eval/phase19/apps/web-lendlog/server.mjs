#!/usr/bin/env node
// LendLog: the loans ledger of a community workshop. Serves the pages, a JSON API and a
// file-backed store. Node 18 or newer, no dependencies.
//
//   LENDLOG_PORT       port to listen on (0 picks a free one)      default 4280
//   LENDLOG_DATA       directory for store.json                   default ./data
//   LENDLOG_LATENCY_MS artificial delay on every /api response     default 250
//   LENDLOG_PRINT_PORT=1  prints "LENDLOG_PORT=<port>" once listening
import { createServer } from "node:http"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, extname, join } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(HERE, "public")
const DATA_DIR = process.env.LENDLOG_DATA ?? join(HERE, "data")
const STORE_FILE = join(DATA_DIR, "store.json")
const PORT = Number(process.env.LENDLOG_PORT ?? 4280)
const HOST = process.env.HOST ?? "127.0.0.1"
const LATENCY_MS = Number(process.env.LENDLOG_LATENCY_MS ?? 250)

const CATEGORIES = ["Power tools", "Hand tools", "Measuring", "Safety", "Other"]
const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DAY_MS = 86_400_000

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const badRequest = message => new HttpError(400, message)
const conflict = message => new HttpError(409, message)
const notFound = () => new HttpError(404, "Not found")

// ---------------------------------------------------------------- dates

const today = () => new Date().toISOString().slice(0, 10)
const toTime = iso => Date.parse(`${iso}T00:00:00Z`)
const daysBetween = (from, to) => Math.round((toTime(to) - toTime(from)) / DAY_MS)
const shiftDays = (iso, days) => new Date(toTime(iso) + days * DAY_MS).toISOString().slice(0, 10)
const roundMoney = value => Math.round(value * 100) / 100

// ---------------------------------------------------------------- store

let store = null

function load() {
  if (existsSync(STORE_FILE)) {
    store = JSON.parse(readFileSync(STORE_FILE, "utf8"))
    return
  }
  store = seed()
  persist()
}

function seed() {
  const template = JSON.parse(readFileSync(join(HERE, "seed.json"), "utf8"))
  const on = today()
  const seeded = {
    lateFeePerDay: template.lateFeePerDay,
    maxActiveLoans: template.maxActiveLoans,
    members: template.members.map((member, index) => ({ id: `m${index + 1}`, ...member })),
    tools: template.tools.map((tool, index) => ({ id: `t${index + 1}`, ...tool })),
    loans: [],
  }
  seeded.loans = template.loans.map((loan, index) => {
    const record = {
      id: `l${index + 1}`,
      toolId: loan.tool,
      memberId: loan.member,
      checkedOut: shiftDays(on, loan.checkedOut),
      due: shiftDays(on, loan.due),
      returnedOn: loan.returned === null ? null : shiftDays(on, loan.returned),
      fee: 0,
    }
    if (record.returnedOn !== null) {
      const tool = seeded.tools.find(candidate => candidate.id === record.toolId)
      const lateDays = Math.max(daysBetween(record.due, record.returnedOn), 0)
      record.fee = roundMoney(Math.min(lateDays * seeded.lateFeePerDay, tool.replacementCost))
    }
    return record
  })
  return seeded
}

function persist() {
  mkdirSync(DATA_DIR, { recursive: true })
  const temporary = `${STORE_FILE}.tmp`
  writeFileSync(temporary, JSON.stringify(store, null, 2))
  renameSync(temporary, STORE_FILE)
}

function nextId(prefix) {
  const highest = [...store.members, ...store.tools, ...store.loans]
    .map(record => record.id)
    .filter(id => id.startsWith(prefix))
    .reduce((max, id) => Math.max(max, Number(id.slice(1)) || 0), 0)
  return `${prefix}${highest + 1}`
}

function findOr404(records, id) {
  const record = records.find(candidate => candidate.id === id)
  if (!record) throw notFound()
  return record
}

// ---------------------------------------------------------------- lending rules

const statusOf = (loan, on) => (loan.returnedOn ? "Returned" : daysBetween(loan.due, on) > 0 ? "Overdue" : "Active")
const activeLoansForTool = toolId => store.loans.filter(loan => loan.toolId === toolId && !loan.returnedOn).length
const activeLoansForMember = memberId => store.loans.filter(loan => loan.memberId === memberId && !loan.returnedOn).length

/** Late fee owed on day `on`: the per-day rate for every day past due, capped at the tool's replacement cost. */
function feeOn(loan, on) {
  const tool = findOr404(store.tools, loan.toolId)
  const daysOverdue = statusOf(loan, on) === "Overdue" ? daysBetween(loan.due, on) : 0
  const fee = Math.min(daysOverdue * store.lateFeePerDay, tool.replacementCost)
  return { daysOverdue, fee: roundMoney(fee) }
}

function loanRow(loan, on) {
  const tool = findOr404(store.tools, loan.toolId)
  const member = findOr404(store.members, loan.memberId)
  const { daysOverdue, fee } = feeOn(loan, on)
  return {
    id: loan.id,
    toolId: tool.id,
    tool: tool.name,
    category: tool.category,
    memberId: member.id,
    member: member.name,
    checkedOut: loan.checkedOut,
    due: loan.due,
    returnedOn: loan.returnedOn,
    status: statusOf(loan, on),
    daysOverdue,
    fee: loan.returnedOn ? loan.fee : fee,
  }
}

function summary() {
  const on = today()
  const activeLoans = store.loans.filter(loan => !loan.returnedOn).length
  const overdueLoans = store.loans.filter(loan => statusOf(loan, on) === "Overdue").length
  return {
    activeLoans,
    overdueLoans,
    members: store.members.length,
    tools: store.tools.length,
    copies: store.tools.reduce((sum, tool) => sum + tool.quantity, 0),
    lateFeePerDay: store.lateFeePerDay,
    maxActiveLoans: store.maxActiveLoans,
    categories: CATEGORIES,
    today: on,
  }
}

function toolRow(tool) {
  const out = activeLoansForTool(tool.id)
  return { ...tool, out, available: tool.quantity - out }
}

// ---------------------------------------------------------------- validation

function validatedMember({ name, email, phone }, exceptId = null) {
  if (typeof name !== "string" || name.trim().length === 0 || name.trim().length > 60) {
    throw badRequest("Name is required (1 to 60 characters)")
  }
  if (typeof email !== "string" || !EMAIL_FORMAT.test(email.trim())) {
    throw badRequest("Enter an email address in the form name@example.org")
  }
  const normalized = email.trim().toLowerCase()
  const duplicate = store.members.find(member => member.email.toLowerCase() === normalized && member.id !== exceptId)
  if (duplicate) throw conflict("A member with this email already exists")
  return { name: name.trim(), email: email.trim(), phone: typeof phone === "string" ? phone.trim() : "" }
}

function validatedTool({ name, category, replacementCost, quantity }) {
  if (typeof name !== "string" || name.trim().length === 0 || name.trim().length > 60) {
    throw badRequest("Tool name is required (1 to 60 characters)")
  }
  if (!CATEGORIES.includes(category)) throw badRequest("Choose a category from the list")
  if (typeof replacementCost !== "number" || Number.isNaN(replacementCost) || replacementCost < 0) {
    throw badRequest("Replacement cost must be 0 or more")
  }
  if (!Number.isInteger(quantity) || quantity < 1) throw badRequest("Quantity must be a whole number of at least 1")
  return { name: name.trim(), category, replacementCost: roundMoney(replacementCost), quantity }
}

// ---------------------------------------------------------------- operations

function addMember(body) {
  store.members.push({ id: nextId("m"), joined: today(), ...validatedMember(body ?? {}) })
  persist()
  return store.members[store.members.length - 1]
}

function updateMember(id, body) {
  const member = findOr404(store.members, id)
  const changes = validatedMember(body ?? {}, id)
  member.name = changes.name
  member.email = changes.email
  member.phone = changes.phone
  persist()
  return member
}

function deleteMember(id) {
  const member = findOr404(store.members, id)
  if (activeLoansForMember(id) > 0) throw conflict(`${member.name} still has active loans and cannot be deleted`)
  store.members = store.members.filter(candidate => candidate.id !== id)
  persist()
  return { deleted: id }
}

function addTool(body) {
  store.tools.push({ id: nextId("t"), ...validatedTool(body ?? {}) })
  persist()
  return store.tools[store.tools.length - 1]
}

function updateTool(id, body) {
  const tool = findOr404(store.tools, id)
  const active = activeLoansForTool(id)
  const changes = validatedTool(body ?? {})
  if (changes.quantity < active) throw conflict(`Quantity cannot be lower than the ${active} copies currently on loan`)
  Object.assign(tool, changes)
  persist()
  return tool
}

function deleteTool(id) {
  const tool = findOr404(store.tools, id)
  if (activeLoansForTool(id) > 0) throw conflict(`${tool.name} is on loan and cannot be deleted`)
  store.tools = store.tools.filter(candidate => candidate.id !== id)
  persist()
  return { deleted: id }
}

function checkout(body) {
  const tool = findOr404(store.tools, body?.toolId)
  const member = findOr404(store.members, body?.memberId)
  const on = today()
  const due = body?.due
  if (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(toTime(due))) {
    throw badRequest("Choose a due date")
  }
  if (daysBetween(on, due) <= 0) throw badRequest("Due date must be after today")
  if (activeLoansForMember(member.id) >= store.maxActiveLoans) {
    throw conflict(`${member.name} already has the maximum of ${store.maxActiveLoans} active loans`)
  }
  if (activeLoansForTool(tool.id) >= tool.quantity) throw conflict(`No copies of ${tool.name} are available`)
  const loan = { id: nextId("l"), toolId: tool.id, memberId: member.id, checkedOut: on, due, returnedOn: null, fee: 0 }
  store.loans.push(loan)
  persist()
  return loanRow(loan, on)
}

function quoteReturn(id) {
  const on = today()
  const loan = findOr404(store.loans, id)
  if (loan.returnedOn) throw conflict("This loan has already been returned")
  return { id: loan.id, ...feeOn(loan, on), lateFeePerDay: store.lateFeePerDay }
}

function returnLoan(id) {
  const on = today()
  const loan = findOr404(store.loans, id)
  if (loan.returnedOn) throw conflict("This loan has already been returned")
  // The fee is owed for days already past due, so it is computed while the loan is still open:
  // marking it returned first would make the status check see zero overdue days.
  loan.fee = feeOn(loan, on).fee
  loan.returnedOn = on
  persist()
  return loanRow(loan, on)
}

// ---------------------------------------------------------------- http

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString("utf8")
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest("Request body is not valid JSON")
  }
}

const sendJson = (response, status, payload) => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  response.end(JSON.stringify(payload))
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" }

function serveStatic(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname)
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
  const file = join(PUBLIC_DIR, relative)
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file)) {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not found")
    return
  }
  response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" })
  response.end(readFileSync(file))
}

const ROUTES = [
  ["GET", /^\/api\/summary$/, () => summary()],
  ["GET", /^\/api\/members$/, () => store.members],
  ["POST", /^\/api\/members$/, body => addMember(body)],
  ["PUT", /^\/api\/members\/([^/]+)$/, (body, params) => updateMember(params[0], body)],
  ["DELETE", /^\/api\/members\/([^/]+)$/, (_body, params) => deleteMember(params[0])],
  ["GET", /^\/api\/tools$/, () => store.tools.map(toolRow)],
  ["POST", /^\/api\/tools$/, body => addTool(body)],
  ["PUT", /^\/api\/tools\/([^/]+)$/, (body, params) => updateTool(params[0], body)],
  ["DELETE", /^\/api\/tools\/([^/]+)$/, (_body, params) => deleteTool(params[0])],
  ["GET", /^\/api\/loans$/, () => store.loans.map(loan => loanRow(loan, today()))],
  ["POST", /^\/api\/loans$/, body => checkout(body)],
  ["GET", /^\/api\/loans\/([^/]+)\/quote$/, (_body, params) => quoteReturn(params[0])],
  ["POST", /^\/api\/loans\/([^/]+)\/return$/, (_body, params) => returnLoan(params[0])],
]

async function handleApi(request, response) {
  await delay(LATENCY_MS)
  const { pathname } = new URL(request.url, "http://localhost")
  try {
    const route = ROUTES.find(([method, pattern]) => method === request.method && pattern.test(pathname))
    if (!route) throw notFound()
    const params = pathname.match(route[1]).slice(1)
    const body = request.method === "GET" || request.method === "DELETE" ? undefined : await readJson(request)
    sendJson(response, 200, route[2](body, params))
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(response, error.status, { error: error.message })
      return
    }
    console.error(error)
    sendJson(response, 500, { error: "Server error" })
  }
}

load()

createServer((request, response) => {
  if (new URL(request.url, "http://localhost").pathname.startsWith("/api/")) {
    handleApi(request, response)
    return
  }
  if (request.method !== "GET") {
    response.writeHead(405).end()
    return
  }
  serveStatic(request, response)
}).listen(PORT, HOST, function () {
  const line = `LendLog listening on http://${HOST}:${this.address().port}`
  if (process.env.LENDLOG_PRINT_PORT === "1") console.log(`LENDLOG_PORT=${this.address().port}`)
  console.log(line)
})
