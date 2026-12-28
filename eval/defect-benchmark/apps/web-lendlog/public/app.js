/* LendLog front end: hash-routed views over the JSON API. */
"use strict"

class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers: options.body === undefined ? undefined : { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(payload.error || `Request failed (${response.status})`, response.status)
  return payload
}

// ---------------------------------------------------------------- helpers

const view = document.getElementById("view")
const toast = document.getElementById("toast")

const esc = value =>
  String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character])
const money = value => `$${Number(value).toFixed(2)}`
const titleCase = text => text.charAt(0).toUpperCase() + text.slice(1)

let toastTimer = null
function showToast(message) {
  toast.textContent = message
  toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.hidden = true
  }, 4000)
}

function setLoading() {
  view.innerHTML = '<p class="loading" role="status">Loading…</p>'
}

function loadError(error) {
  return `<h1>LendLog</h1><div class="alert error" role="alert">Could not load data: ${esc(error.message)}</div>`
}

function markMissing(form) {
  const missing = [...form.querySelectorAll("[required]")].filter(field => field.value.trim() === "")
  for (const field of form.querySelectorAll("[aria-invalid]")) field.removeAttribute("aria-invalid")
  for (const field of missing) field.setAttribute("aria-invalid", "true")
  return missing
}

function showFormAlert(form, message) {
  const alert = form.querySelector(".form-alert")
  alert.textContent = message
  alert.hidden = false
}

function clearFormAlert(form) {
  const alert = form.querySelector(".form-alert")
  alert.hidden = true
  alert.textContent = ""
}

const labelOf = field => field.form.querySelector(`label[for="${field.id}"]`)?.textContent ?? field.name

function sortHeader(label, key, sort) {
  const active = sort.key === key
  const nextDir = active && sort.dir === "asc" ? "desc" : "asc"
  const arrow = active ? (sort.dir === "asc" ? " ↑" : " ↓") : ""
  const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"
  return (
    `<th scope="col" aria-sort="${ariaSort}"><button type="button" class="sort" data-sort-key="${key}" data-sort-dir="${nextDir}"` +
    ` aria-label="Sort by ${label.toLowerCase()}">${label}${arrow}</button></th>`
  )
}

function sortRows(rows, sort) {
  const compare = (left, right) => {
    const a = left[sort.key]
    const b = right[sort.key]
    const order = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { sensitivity: "base" })
    return sort.dir === "desc" ? -order : order
  }
  return [...rows].sort(compare)
}

function downloadCsv(lines, fileName) {
  const csv = lines.map(line => line.map(cell => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// ---------------------------------------------------------------- state

const LOAN_FILTERS = { all: "", active: "Active", overdue: "Overdue", returned: "Returned" }

function freshState() {
  return {
    summary: null,
    members: [],
    memberSearch: "",
    editingMemberId: null,
    tools: [],
    toolSearch: "",
    toolCategory: "All",
    toolSort: { key: "name", dir: "asc" },
    editingToolId: null,
    checkoutToolId: null,
    loans: [],
    loanSearch: "",
    loanFilter: "all",
    loanSort: { key: "due", dir: "asc" },
    returnLoanId: null,
  }
}
let state = freshState()

async function loadAll() {
  const [summary, members, tools, loans] = await Promise.all([
    request("/api/summary"),
    request("/api/members"),
    request("/api/tools"),
    request("/api/loans"),
  ])
  Object.assign(state, { summary, members, tools, loans })
}

// ---------------------------------------------------------------- dashboard

async function showDashboard() {
  setLoading()
  try {
    state.summary = await request("/api/summary")
  } catch (error) {
    view.innerHTML = loadError(error)
    return
  }
  const { summary } = state
  view.innerHTML = `
    <h1>Dashboard</h1>
    <section class="cards" aria-label="Loan summary">
      <div class="card"><div class="label">Active loans</div><div class="value" id="active-loans">${summary.activeLoans}</div></div>
      <div class="card"><div class="label">Overdue loans</div><div class="value" id="overdue-loans">${summary.overdueLoans}</div></div>
      <div class="card"><div class="label">Members</div><div class="value" id="member-count">${summary.members}</div></div>
      <div class="card"><div class="label">Tools</div><div class="value" id="tool-count">${summary.tools}</div></div>
    </section>
    <section class="panel">
      <h2>Lending rules at a glance</h2>
      <ul>
        <li>Late fee: ${money(summary.lateFeePerDay)} per day past the due date, never more than the tool's replacement cost.</li>
        <li>Each member may have at most ${summary.maxActiveLoans} active loans.</li>
      </ul>
      <p>Today is ${esc(summary.today)}. See <a href="#/rules">Rules</a> for every rule.</p>
    </section>`
}

// ---------------------------------------------------------------- rules

async function showRules() {
  setLoading()
  try {
    state.summary = await request("/api/summary")
  } catch (error) {
    view.innerHTML = loadError(error)
    return
  }
  const { summary } = state
  view.innerHTML = `
    <h1>Rules</h1>
    <section class="panel">
      <p>LendLog applies these lending rules. Today is ${esc(summary.today)}.</p>
      <ol class="rules">
        <li>A loan is active until the tool is returned.</li>
        <li>A loan is overdue once today is later than its due date.</li>
        <li>The late fee is ${money(summary.lateFeePerDay)} for each day past the due date, and never more than the tool's replacement cost.</li>
        <li>A member may have at most ${summary.maxActiveLoans} active loans.</li>
        <li>A tool can be checked out only while at least one copy is available.</li>
        <li>The due date must be after today.</li>
        <li>A member needs a name and a valid, unique email address.</li>
        <li>A tool's replacement cost must be 0 or more, and its quantity at least 1.</li>
        <li>A member or tool with active loans cannot be deleted.</li>
      </ol>
    </section>`
}

// ---------------------------------------------------------------- members

async function showMembers() {
  setLoading()
  try {
    state.members = await request("/api/members")
  } catch (error) {
    view.innerHTML = loadError(error)
    return
  }
  view.innerHTML = `
    <h1>Members</h1>
    <section class="panel" aria-labelledby="add-member-heading">
      <h2 id="add-member-heading">Add member</h2>
      <form id="member-form" novalidate>
        <div class="form-alert" role="alert" hidden></div>
        <div class="fields">
          <div><label for="member-name">Name</label><input id="member-name" name="name" type="text" required></div>
          <div><label for="member-email">Email</label><input id="member-email" name="email" type="email" required></div>
          <div><label for="member-phone">Phone</label><input id="member-phone" name="phone" type="tel"></div>
        </div>
        <button type="submit">Add member</button>
        <button type="button" id="export-csv">Export CSV</button>
      </form>
    </section>
    <section class="panel">
      <h2>All members</h2>
      <div class="alert error" role="alert" id="member-list-alert" hidden></div>
      <div class="toolbar"><div><label for="member-search">Search members</label>
        <input id="member-search" type="search" placeholder="Name, email or phone"></div></div>
      <div id="member-list"></div>
    </section>`
  bindMemberForm()
  bindMemberList()
  renderMemberList()
}

function memberRow(member) {
  if (member.id === state.editingMemberId) {
    return `
      <tr class="editing" data-id="${member.id}">
        <td colspan="5">
          <form class="edit-form" novalidate>
            <div class="form-alert" role="alert" hidden></div>
            <div class="fields">
              <div><label for="edit-name-${member.id}">Name</label><input id="edit-name-${member.id}" name="name" type="text" required value="${esc(member.name)}"></div>
              <div><label for="edit-email-${member.id}">Email</label><input id="edit-email-${member.id}" name="email" type="email" required value="${esc(member.email)}"></div>
              <div><label for="edit-phone-${member.id}">Phone</label><input id="edit-phone-${member.id}" name="phone" type="tel" value="${esc(member.phone)}"></div>
            </div>
            <button type="submit">Save changes</button>
            <button type="button" data-action="cancel-edit">Cancel</button>
          </form>
        </td>
      </tr>`
  }
  return `
    <tr data-id="${member.id}">
      <td>${esc(member.name)}</td>
      <td>${esc(member.email)}</td>
      <td>${esc(member.phone)}</td>
      <td>${esc(member.joined)}</td>
      <td class="actions">
        <button type="button" data-action="edit" aria-label="Edit ${esc(member.name)}">Edit</button>
        <button type="button" data-action="delete" aria-label="Delete ${esc(member.name)}">Delete</button>
      </td>
    </tr>`
}

function renderMemberList() {
  const container = document.getElementById("member-list")
  if (!container) return
  const term = state.memberSearch.trim().toLowerCase()
  const matching = state.members.filter(member => !term || `${member.name} ${member.email} ${member.phone}`.toLowerCase().includes(term))
  container.innerHTML = `
    <table class="records">
      <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Joined</th><th scope="col">Actions</th></tr></thead>
      <tbody>${matching.map(memberRow).join("")}</tbody>
    </table>
    <p class="count">${matching.length} member${matching.length === 1 ? "" : "s"}</p>`
}

function exportMembersCsv() {
  const lines = [["Name", "Email", "Phone", "Joined"], ...state.members.map(member => [member.name, member.email, member.phone, member.joined])]
  downloadCsv(lines, "members.csv")
  showToast(`Exported ${state.members.length} members`)
}

function memberBody(form) {
  return { name: form.elements.name.value.trim(), email: form.elements.email.value.trim(), phone: form.elements.phone.value.trim() }
}

function bindMemberForm() {
  const addMemberForm = document.getElementById("member-form")
  addMemberForm.addEventListener("submit", async event => {
    event.preventDefault()
    clearFormAlert(addMemberForm)
    const missing = markMissing(addMemberForm)
    if (missing.length > 0) {
      showFormAlert(addMemberForm, `${titleCase(labelOf(missing[0]))} is required`)
      return
    }
    const submit = addMemberForm.querySelector('button[type="submit"]')
    submit.disabled = true
    try {
      await request("/api/members", { method: "POST", body: memberBody(addMemberForm) })
      addMemberForm.reset()
      showToast("Member added")
      state.members = await request("/api/members")
      renderMemberList()
    } catch (error) {
      showFormAlert(addMemberForm, error.message)
    } finally {
      submit.disabled = false
    }
  })
  document.getElementById("export-csv").addEventListener("click", exportMembersCsv)
}

function showListAlert(message) {
  const alert = document.getElementById("member-list-alert")
  alert.textContent = message
  alert.hidden = false
}

function bindMemberList() {
  document.getElementById("member-search").addEventListener("input", event => {
    state.memberSearch = event.target.value
    renderMemberList()
  })
  const container = document.getElementById("member-list")
  container.addEventListener("click", async event => {
    const button = event.target.closest("button[data-action]")
    if (!button) return
    const row = button.closest("tr[data-id]")
    const id = row.dataset.id
    const member = state.members.find(candidate => candidate.id === id)
    if (button.dataset.action === "edit") {
      state.editingMemberId = id
      renderMemberList()
    } else if (button.dataset.action === "cancel-edit") {
      state.editingMemberId = null
      renderMemberList()
    } else if (button.dataset.action === "delete") {
      try {
        await request(`/api/members/${id}`, { method: "DELETE" })
        showToast(`Deleted ${member.name}`)
        state.members = await request("/api/members")
        renderMemberList()
      } catch (error) {
        showListAlert(error.message)
      }
    }
  })
  container.addEventListener("submit", async event => {
    if (!event.target.matches(".edit-form")) return
    event.preventDefault()
    const form = event.target
    clearFormAlert(form)
    const missing = markMissing(form)
    if (missing.length > 0) {
      showFormAlert(form, `${titleCase(labelOf(missing[0]))} is required`)
      return
    }
    const id = form.closest("tr[data-id]").dataset.id
    try {
      await request(`/api/members/${id}`, { method: "PUT", body: memberBody(form) })
      state.editingMemberId = null
      showToast("Changes saved")
      state.members = await request("/api/members")
      renderMemberList()
    } catch (error) {
      showFormAlert(form, error.message)
    }
  })
}

// ---------------------------------------------------------------- tools

async function showTools() {
  setLoading()
  try {
    const [summary, tools] = await Promise.all([request("/api/summary"), request("/api/tools")])
    Object.assign(state, { summary, tools })
  } catch (error) {
    view.innerHTML = loadError(error)
    return
  }
  view.innerHTML = `
    <h1>Tools</h1>
    <section class="panel" aria-labelledby="add-tool-heading">
      <h2 id="add-tool-heading">Add tool</h2>
      <form id="tool-form" novalidate>
        <div class="form-alert" role="alert" hidden></div>
        <div class="fields">
          <div><label for="tool-name">Tool name</label><input id="tool-name" name="name" type="text" required></div>
          <div><label for="tool-category">Category</label>
            <select id="tool-category" name="category">${state.summary.categories.map(category => `<option>${esc(category)}</option>`).join("")}</select></div>
          <div><label for="tool-cost">Replacement cost</label><input id="tool-cost" name="replacementCost" type="number" step="0.01" required></div>
          <div><label for="tool-quantity">Quantity</label><input id="tool-quantity" name="quantity" type="number" step="1" required></div>
        </div>
        <button type="submit">Add tool</button>
      </form>
    </section>
    <section class="panel">
      <h2>All tools</h2>
      <div class="alert error" role="alert" id="tool-list-alert" hidden></div>
      <div id="checkout-panel"></div>
      <div class="toolbar">
        <div><label for="tool-search">Search tools</label><input id="tool-search" type="search" placeholder="Tool name"></div>
        <div><label for="tool-filter">Category</label>
          <select id="tool-filter"><option>All</option>${state.summary.categories.map(category => `<option>${esc(category)}</option>`).join("")}</select></div>
      </div>
      <div id="tool-list"></div>
    </section>`
  bindToolForm()
  bindToolList()
  renderToolList()
}

function toolBody(form) {
  return {
    name: form.elements.name.value.trim(),
    category: form.elements.category.value,
    replacementCost: Number(form.elements.replacementCost.value),
    quantity: Number(form.elements.quantity.value),
  }
}

function bindToolForm() {
  const form = document.getElementById("tool-form")
  form.addEventListener("submit", async event => {
    event.preventDefault()
    clearFormAlert(form)
    const missing = markMissing(form)
    if (missing.length > 0) {
      showFormAlert(form, `${titleCase(labelOf(missing[0]))} is required`)
      return
    }
    const submit = form.querySelector('button[type="submit"]')
    submit.disabled = true
    try {
      await request("/api/tools", { method: "POST", body: toolBody(form) })
      form.reset()
      showToast("Tool added")
      state.tools = await request("/api/tools")
      renderToolList()
    } catch (error) {
      showFormAlert(form, error.message)
    } finally {
      submit.disabled = false
    }
  })
}

function toolRow(tool) {
  if (tool.id === state.editingToolId) {
    return `
      <tr class="editing" data-id="${tool.id}">
        <td colspan="6">
          <form class="edit-form" novalidate>
            <div class="form-alert" role="alert" hidden></div>
            <div class="fields">
              <div><label for="edit-tool-name-${tool.id}">Tool name</label><input id="edit-tool-name-${tool.id}" name="name" type="text" required value="${esc(tool.name)}"></div>
              <div><label for="edit-tool-category-${tool.id}">Category</label>
                <select id="edit-tool-category-${tool.id}" name="category">${state.summary.categories.map(category => `<option${category === tool.category ? " selected" : ""}>${esc(category)}</option>`).join("")}</select></div>
              <div><label for="edit-tool-cost-${tool.id}">Replacement cost</label><input id="edit-tool-cost-${tool.id}" name="replacementCost" type="number" step="0.01" required value="${tool.replacementCost}"></div>
              <div><label for="edit-tool-quantity-${tool.id}">Quantity</label><input id="edit-tool-quantity-${tool.id}" name="quantity" type="number" step="1" required value="${tool.quantity}"></div>
            </div>
            <button type="submit">Save changes</button>
            <button type="button" data-action="cancel-edit">Cancel</button>
          </form>
        </td>
      </tr>`
  }
  return `
    <tr data-id="${tool.id}">
      <td>${esc(tool.name)}</td>
      <td>${esc(tool.category)}</td>
      <td>${money(tool.replacementCost)}</td>
      <td>${tool.quantity}</td>
      <td>${tool.available}</td>
      <td class="actions">
        <button type="button" data-action="checkout" aria-label="Check out ${esc(tool.name)}">Check out</button>
        <button type="button" data-action="edit" aria-label="Edit ${esc(tool.name)}">Edit</button>
        <button type="button" data-action="delete" aria-label="Delete ${esc(tool.name)}">Delete</button>
      </td>
    </tr>`
}

function renderCheckoutPanel() {
  const container = document.getElementById("checkout-panel")
  if (!container) return
  const tool = state.tools.find(candidate => candidate.id === state.checkoutToolId)
  if (!tool) {
    container.innerHTML = ""
    return
  }
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  container.innerHTML = `
    <div class="inline-panel" aria-labelledby="checkout-heading">
      <h2 id="checkout-heading">Check out ${esc(tool.name)}</h2>
      <div class="alert error" role="alert" id="checkout-alert" hidden></div>
      <form id="checkout-form" novalidate>
        <div class="fields">
          <div><label for="checkout-member">Member</label>
            <select id="checkout-member" name="memberId" required>
              <option value="">Choose a member</option>
              ${state.members.map(member => `<option value="${member.id}">${esc(member.name)}</option>`).join("")}
            </select></div>
          <div><label for="checkout-due">Due date</label><input id="checkout-due" name="due" type="date" required value="${nextWeek}" min="${tomorrow}"></div>
        </div>
        <button type="submit">Confirm checkout</button>
        <button type="button" data-action="cancel-checkout">Cancel</button>
      </form>
    </div>`
}

function renderToolList() {
  const container = document.getElementById("tool-list")
  if (!container) return
  const term = state.toolSearch.trim().toLowerCase()
  const matching = state.tools.filter(tool => tool.name.toLowerCase().includes(term) && (state.toolCategory === "All" || tool.category === state.toolCategory))
  const sorted = sortRows(matching, state.toolSort)
  container.innerHTML = `
    <table class="records">
      <thead><tr>${sortHeader("Name", "name", state.toolSort)}<th scope="col">Category</th>${sortHeader("Replacement cost", "replacementCost", state.toolSort)}<th scope="col">Quantity</th><th scope="col">Available</th><th scope="col">Actions</th></tr></thead>
      <tbody>${sorted.map(toolRow).join("")}</tbody>
    </table>
    <p class="count">${sorted.length} tool${sorted.length === 1 ? "" : "s"}</p>`
}

function showToolAlert(message) {
  const alert = document.getElementById("tool-list-alert")
  alert.textContent = message
  alert.hidden = false
}

async function refreshTools() {
  const [summary, tools, loans] = await Promise.all([request("/api/summary"), request("/api/tools"), request("/api/loans")])
  Object.assign(state, { summary, tools, loans })
}

function bindToolList() {
  document.getElementById("tool-search").addEventListener("input", event => {
    state.toolSearch = event.target.value
    renderToolList()
  })
  document.getElementById("tool-filter").addEventListener("change", event => {
    state.toolCategory = event.target.value
    renderToolList()
  })
  const section = document.getElementById("tool-list").closest("section")
  section.addEventListener("click", async event => {
    const sort = event.target.closest("button[data-sort-key]")
    if (sort) {
      state.toolSort = { key: sort.dataset.sortKey, dir: sort.dataset.sortDir }
      renderToolList()
      return
    }
    const button = event.target.closest("button[data-action]")
    if (!button) return
    const row = button.closest("tr[data-id]")
    const id = row?.dataset.id
    const action = button.dataset.action
    if (action === "edit" || action === "checkout") {
      state.editingToolId = action === "edit" ? id : null
      state.checkoutToolId = action === "checkout" ? id : null
      renderToolList()
      renderCheckoutPanel()
    } else if (action === "cancel-edit") {
      state.editingToolId = null
      renderToolList()
    } else if (action === "cancel-checkout") {
      state.checkoutToolId = null
      renderToolList()
      renderCheckoutPanel()
    } else if (action === "delete") {
      try {
        await request(`/api/tools/${id}`, { method: "DELETE" })
        showToast("Tool deleted")
        await refreshTools()
        renderToolList()
      } catch (error) {
        showToolAlert(error.message)
      }
    }
  })
  section.addEventListener("submit", async event => {
    event.preventDefault()
    if (event.target.id === "checkout-form") {
      const form = event.target
      const tool = state.tools.find(candidate => candidate.id === state.checkoutToolId)
      try {
        const loan = await request("/api/loans", { method: "POST", body: { toolId: tool.id, memberId: form.elements.memberId.value, due: form.elements.due.value } })
        state.checkoutToolId = null
        showToast(`${tool.name} checked out`)
        await refreshTools()
        renderToolList()
        renderCheckoutPanel()
      } catch (error) {
        const alert = document.getElementById("checkout-alert")
        alert.textContent = error.message
        alert.hidden = false
      }
      return
    }
    if (!event.target.matches(".edit-form")) return
    const form = event.target
    clearFormAlert(form)
    const missing = markMissing(form)
    if (missing.length > 0) {
      showFormAlert(form, `${titleCase(labelOf(missing[0]))} is required`)
      return
    }
    const id = form.closest("tr[data-id]").dataset.id
    try {
      await request(`/api/tools/${id}`, { method: "PUT", body: toolBody(form) })
      state.editingToolId = null
      showToast("Changes saved")
      await refreshTools()
      renderToolList()
    } catch (error) {
      showFormAlert(form, error.message)
    }
  })
}

// ---------------------------------------------------------------- loans

async function showLoans() {
  setLoading()
  try {
    const [loans, summary] = await Promise.all([request("/api/loans"), request("/api/summary")])
    Object.assign(state, { loans, summary })
  } catch (error) {
    view.innerHTML = loadError(error)
    return
  }
  view.innerHTML = `
    <h1>Loans</h1>
    <section class="panel">
      <div id="return-panel"></div>
      <div class="toolbar">
        <div><label for="loan-search">Search loans</label><input id="loan-search" type="search" placeholder="Tool or member"></div>
        <div><label for="loan-filter">Show</label>
          <select id="loan-filter">
            <option value="all">All loans</option>
            <option value="active">Active loans</option>
            <option value="overdue">Overdue loans</option>
            <option value="returned">Returned loans</option>
          </select></div>
      </div>
      <div id="loan-list"></div>
    </section>`
  bindLoanControls()
  renderLoanList()
}

function loanRow(loan) {
  return `
    <tr data-id="${loan.id}">
      <td>${esc(loan.tool)}</td>
      <td>${esc(loan.member)}</td>
      <td>${esc(loan.checkedOut)}</td>
      <td>${esc(loan.due)}</td>
      <td><span class="badge ${loan.status}">${loan.status}</span></td>
      <td>${loan.returnedOn ? money(loan.fee) : loan.status === "Overdue" ? `${money(loan.fee)} so far` : "—"}</td>
      <td class="actions">${loan.returnedOn ? "" : `<button type="button" data-action="return" aria-label="Return ${esc(loan.tool)}">Return</button>`}</td>
    </tr>`
}

async function renderReturnPanel() {
  const container = document.getElementById("return-panel")
  if (!container) return
  const loan = state.loans.find(candidate => candidate.id === state.returnLoanId)
  if (!loan) {
    container.innerHTML = ""
    return
  }
  try {
    const quote = await request(`/api/loans/${loan.id}/quote`)
    const late = quote.daysOverdue > 0 ? `${quote.daysOverdue} day${quote.daysOverdue === 1 ? "" : "s"} overdue` : "not overdue"
    container.innerHTML = `
      <div class="inline-panel" aria-labelledby="return-heading">
        <h2 id="return-heading">Return ${esc(loan.tool)}</h2>
        <p>Borrowed by ${esc(loan.member)}. Due ${esc(loan.due)}, ${late}. Late fee: <strong>${money(quote.fee)}</strong>.</p>
        <div class="alert error" role="alert" id="return-alert" hidden></div>
        <button type="button" class="primary" id="confirm-return">Confirm return</button>
        <button type="button" data-action="cancel-return">Cancel</button>
      </div>`
  } catch (error) {
    container.innerHTML = `<div class="alert error" role="alert">${esc(error.message)}</div>`
  }
}

function renderLoanList() {
  const container = document.getElementById("loan-list")
  if (!container) return
  const term = state.loanSearch.trim().toLowerCase()
  const wanted = LOAN_FILTERS[state.loanFilter]
  const matching = state.loans.filter(
    loan =>
      (!term || `${loan.tool} ${loan.member}`.toLowerCase().includes(term)) &&
      (state.loanFilter === "all" || loan.status === wanted),
  )
  const sorted = sortRows(matching, state.loanSort)
  container.innerHTML = `
    <table class="records">
      <thead><tr>${sortHeader("Tool", "tool", state.loanSort)}${sortHeader("Member", "member", state.loanSort)}<th scope="col">Checked out</th>${sortHeader("Due date", "due", state.loanSort)}<th scope="col">Status</th><th scope="col">Late fee</th><th scope="col">Actions</th></tr></thead>
      <tbody>${sorted.map(loanRow).join("")}</tbody>
    </table>
    <p class="count">${sorted.length} loan${sorted.length === 1 ? "" : "s"}</p>`
}

function bindLoanControls() {
  document.getElementById("loan-search").addEventListener("input", event => {
    state.loanSearch = event.target.value
    renderLoanList()
  })
  document.getElementById("loan-filter").addEventListener("change", event => {
    state.loanFilter = event.target.value
    renderLoanList()
  })
  const section = document.getElementById("loan-list").closest("section")
  section.addEventListener("click", async event => {
    const sort = event.target.closest("button[data-sort-key]")
    if (sort) {
      state.loanSort = { key: sort.dataset.sortKey, dir: sort.dataset.sortDir }
      renderLoanList()
      return
    }
    const button = event.target.closest("button[data-action]")
    if (!button) return
    if (button.dataset.action === "return") {
      state.returnLoanId = button.closest("tr[data-id]").dataset.id
      await renderReturnPanel()
    } else if (button.dataset.action === "cancel-return") {
      state.returnLoanId = null
      await renderReturnPanel()
    }
  })
  document.getElementById("return-panel").addEventListener("click", async event => {
    if (event.target.id !== "confirm-return") return
    const loan = state.loans.find(candidate => candidate.id === state.returnLoanId)
    try {
      const returned = await request(`/api/loans/${loan.id}/return`, { method: "POST" })
      state.returnLoanId = null
      showToast(`${loan.tool} returned${returned.fee > 0 ? ` with a late fee of ${money(returned.fee)}` : ""}`)
      state.loans = await request("/api/loans")
      await renderReturnPanel()
      renderLoanList()
    } catch (error) {
      const alert = document.getElementById("return-alert")
      alert.textContent = error.message
      alert.hidden = false
    }
  })
}

// ---------------------------------------------------------------- routing

const routes = { "/": showDashboard, "/loans": showLoans, "/members": showMembers, "/tools": showTools, "/rules": showRules }

function showNotFound() {
  view.innerHTML = '<h1>Page not found</h1><p><a href="#/">Back to the dashboard</a></p>'
}

function navigate() {
  const path = location.hash.replace(/^#/, "") || "/"
  if (!location.hash) history.replaceState(null, "", "#/")
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === path) link.setAttribute("aria-current", "page")
    else link.removeAttribute("aria-current")
  }
  state = freshState()
  ;(routes[path] ?? showNotFound)()
}

addEventListener("hashchange", navigate)
navigate()
