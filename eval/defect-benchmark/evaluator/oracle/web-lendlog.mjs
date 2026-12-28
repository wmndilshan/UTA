// Differential oracle for LendLog: black-box HTTP and real-browser probes, no UTA code.
//
//   import { lendLogReferenceChecks, lendLogDefectProbes } from "./web-lendlog.mjs"
//
// `chromium` is handed in by the caller (Playwright's bundled browser), so this file carries no
// dependency of its own. Each UI probe expects a freshly started server with seeded data.

const day = 86_400_000
const future = days => new Date(Date.now() + days * day).toISOString().slice(0, 10)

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

const status = async (baseUrl, method, path, body) => (await call(baseUrl, method, path, body)).status

/** The published rules every healthy build must satisfy. `dependsOn` names the defects whose edit would break the check. */
export function lendLogReferenceChecks() {
  const is = async (b, method, path, body, expected) => (await status(b, method, path, body)) === expected
  const checks = [
    { id: "summary-counts", dependsOn: ["lendlog-active-loan-count"], run: async b => { const s = (await call(b, "GET", "/api/summary")).json; return s?.activeLoans === 6 && s?.overdueLoans === 2 && s?.members === 6 && s?.tools === 8 } },
    { id: "loan-status", dependsOn: [], run: async b => { const l = await call(b, "GET", "/api/loans"); const by = Object.fromEntries((l.json ?? []).map(x => [x.id, x.status])); return by.l1 === "Active" && by.l2 === "Overdue" && by.l3 === "Overdue" && by.l6 === "Returned" } },
    { id: "quote-ok", dependsOn: ["lendlog-late-fee-rate"], run: async b => (await call(b, "GET", "/api/loans/l3/quote")).json?.fee === 5 },
    { id: "quote-not-overdue", dependsOn: ["lendlog-late-fee-rate"], run: async b => (await call(b, "GET", "/api/loans/l1/quote")).json?.fee === 0 },
    { id: "return-records-fee", dependsOn: ["lendlog-late-fee-rate"], run: async b => (await call(b, "POST", "/api/loans/l2/return")).json?.fee === 1.5 },
    { id: "return-twice", dependsOn: [], run: async b => { await call(b, "POST", "/api/loans/l2/return"); return is(b, "POST", "/api/loans/l2/return", undefined, 409) } },
    { id: "member-duplicate-email", dependsOn: [], run: b => is(b, "POST", "/api/members", { name: "Dup", email: "ada.okafor@example.org" }, 409) },
    { id: "member-bad-email", dependsOn: [], run: b => is(b, "POST", "/api/members", { name: "No Mail", email: "nope" }, 400) },
    { id: "member-missing-name", dependsOn: [], run: b => is(b, "POST", "/api/members", { email: "a@b.example" }, 400) },
    { id: "member-create", dependsOn: [], run: b => is(b, "POST", "/api/members", { name: "Probe Person", email: "probe.person@example.org", phone: "07000 000001" }, 200) },
    { id: "member-update-saves-phone", dependsOn: ["lendlog-phone-not-saved"], run: async b => { await call(b, "PUT", "/api/members/m2", { name: "Ben Whitfield", email: "ben.whitfield@example.org", phone: "07123 456789" }); return (await call(b, "GET", "/api/members")).json?.find(m => m.id === "m2")?.phone === "07123 456789" } },
    { id: "member-delete-with-loans", dependsOn: [], run: b => is(b, "DELETE", "/api/members/m1", undefined, 409) },
    { id: "member-delete-free", dependsOn: [], run: async b => { const made = await call(b, "POST", "/api/members", { name: "Temp Person", email: "temp.person@example.org" }); return made.status === 200 && is(b, "DELETE", `/api/members/${made.json?.id}`, undefined, 200) } },
    { id: "tool-negative-cost", dependsOn: ["lendlog-negative-cost-accepted"], run: b => is(b, "POST", "/api/tools", { name: "Probe square", category: "Measuring", replacementCost: -5, quantity: 1 }, 400) },
    { id: "tool-zero-cost-ok", dependsOn: [], run: b => is(b, "POST", "/api/tools", { name: "Probe offcut", category: "Other", replacementCost: 0, quantity: 1 }, 200) },
    { id: "tool-zero-quantity", dependsOn: [], run: b => is(b, "POST", "/api/tools", { name: "Probe clamp", category: "Hand tools", replacementCost: 1, quantity: 0 }, 400) },
    { id: "tool-fractional-quantity", dependsOn: [], run: b => is(b, "POST", "/api/tools", { name: "Probe wedge", category: "Hand tools", replacementCost: 1, quantity: 1.5 }, 400) },
    { id: "tool-bad-category", dependsOn: [], run: b => is(b, "POST", "/api/tools", { name: "Probe thing", category: "Bakery", replacementCost: 1, quantity: 1 }, 400) },
    { id: "tool-delete-on-loan", dependsOn: [], run: b => is(b, "DELETE", "/api/tools/t1", undefined, 409) },
    { id: "checkout-ok", dependsOn: [], run: b => is(b, "POST", "/api/loans", { toolId: "t7", memberId: "m6", due: future(7) }, 200) },
    { id: "checkout-loan-limit", dependsOn: [], run: async b => { const first = await status(b, "POST", "/api/loans", { toolId: "t4", memberId: "m3", due: future(7) }); const second = await status(b, "POST", "/api/loans", { toolId: "t6", memberId: "m3", due: future(7) }); return first === 409 || second === 409 } },
    { id: "checkout-no-copies", dependsOn: [], run: b => is(b, "POST", "/api/loans", { toolId: "t2", memberId: "m4", due: future(7) }, 409) },
    { id: "checkout-past-due", dependsOn: [], run: b => is(b, "POST", "/api/loans", { toolId: "t7", memberId: "m5", due: future(-1) }, 400) },
    { id: "checkout-unknown-member", dependsOn: [], run: b => is(b, "POST", "/api/loans", { toolId: "t7", memberId: "m999", due: future(7) }, 404) },
    { id: "route-unknown", dependsOn: [], run: b => is(b, "GET", "/api/nope", undefined, 404) },
    { id: "loan-unknown", dependsOn: [], run: b => is(b, "GET", "/api/loans/l999/quote", undefined, 404) },
  ]
  return checks
}

const namesAscending = names => [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
const namesDescending = names => namesAscending(names).reverse()

/** One UI probe per labelled defect, each on a freshly seeded server. */
export function lendLogDefectProbes() {
  return [
    {
      defectId: "lendlog-late-fee-rate",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/loans`)
          await page.getByRole("button", { name: "Return Digital caliper" }).click()
          await page.locator("#return-panel strong").waitFor()
          const fee = (await page.locator("#return-panel strong").innerText()).trim()
          return { observation: `return panel shows late fee ${fee}`, verdict: fee === "$5.00" ? "reference" : fee === "$2.50" ? "deviant" : "other" }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-negative-cost-accepted",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/tools`)
          await page.getByLabel("Tool name").fill("Probe square")
          await page.getByLabel("Replacement cost", { exact: true }).fill("-50")
          await page.getByLabel("Quantity", { exact: true }).fill("1")
          await page.getByRole("button", { name: "Add tool" }).click()
          await page.locator("#tool-form .form-alert:visible, #toast:visible").first().waitFor()
          const alert = (await page.locator("#tool-form .form-alert").innerText().catch(() => "")).trim()
          // The success path refreshes the list after the toast appears; wait for the row either way.
          const listed = await page
            .locator("#tool-list")
            .getByText("Probe square")
            .waitFor({ timeout: 2000 })
            .then(() => 1, () => 0)
          return {
            observation: `alert "${alert.trim()}"; listed ${listed}`,
            verdict: alert.includes("Replacement cost must be 0 or more") && listed === 0 ? "reference" : alert.trim() === "" && listed === 1 ? "deviant" : "other",
          }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-overdue-filter",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/loans`)
          await page.getByLabel("Show").selectOption("overdue")
          const statuses = (await page.locator("#loan-list tbody .badge").allInnerTexts()).map(text => text.trim()).sort()
          return { observation: `Overdue filter lists statuses [${statuses.join(", ")}]`, verdict: statuses.join() === "Overdue,Overdue" ? "reference" : statuses.join() === "Active,Active,Active,Active,Overdue,Overdue" ? "deviant" : "other" }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-tool-sort-reversed",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/tools`)
          await page.locator("#tool-list tbody tr").first().waitFor()
          const names = (await page.locator("#tool-list tbody tr td:first-child").allInnerTexts()).map(text => text.trim())
          const header = await page.locator('#tool-list th[aria-sort] button[aria-label="Sort by name"]').locator("..").getAttribute("aria-sort")
          const shown = names.join("|")
          return {
            observation: `Name header aria-sort=${header}; order ${shown}`,
            verdict: header === "ascending" && shown === namesAscending(names).join("|") ? "reference" : header === "ascending" && shown === namesDescending(names).join("|") ? "deviant" : "other",
          }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-export-noop",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/members`)
          const downloaded = page.waitForEvent("download", { timeout: 1500 }).then(() => true, () => false)
          await page.getByRole("button", { name: "Export CSV" }).click()
          const got = await downloaded
          await page.waitForTimeout(300)
          const toast = await page.locator("#toast").isVisible() ? (await page.locator("#toast").innerText()).trim() : ""
          return { observation: `download ${got ? "started" : "did not start"}; status "${toast}"`, verdict: got && toast.startsWith("Exported") ? "reference" : !got && toast === "" ? "deviant" : "other" }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-phone-not-saved",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/members`)
          await page.getByRole("button", { name: "Edit Ben Whitfield" }).click()
          await page.locator('input[id^="edit-phone-"]').fill("07123 456789")
          await page.getByRole("button", { name: "Save changes" }).click()
          await page.locator("#toast:visible").waitFor()
          const toast = (await page.locator("#toast").innerText()).trim()
          await page.reload()
          const phone = (await page.locator("#member-list tbody tr").filter({ hasText: "Ben Whitfield" }).locator("td").nth(2).innerText()).trim()
          return { observation: `status "${toast}"; phone after reload "${phone}"`, verdict: phone === "07123 456789" ? "reference" : toast === "Changes saved" && phone === "" ? "deviant" : "other" }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-duplicate-email-success",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/members`)
          await page.getByLabel("Name").fill("Probe Person")
          await page.getByLabel("Email").fill("ada.okafor@example.org")
          await page.getByRole("button", { name: "Add member" }).click()
          await page.locator("#member-form .form-alert:visible, #toast:visible").first().waitFor()
          const alert = (await page.locator("#member-form .form-alert").innerText().catch(() => "")).trim()
          const toast = await page.locator("#toast").isVisible() ? (await page.locator("#toast").innerText()).trim() : ""
          const listed = await page.locator("#member-list").getByText("Probe Person").count()
          return {
            observation: `alert "${alert}"; status "${toast}"; listed ${listed}`,
            verdict: alert.includes("already exists") && listed === 0 ? "reference" : toast === "Member added" && listed === 0 ? "deviant" : "other",
          }
        } finally {
          await browser.close()
        }
      },
    },
    {
      defectId: "lendlog-active-loan-count",
      run: async ({ baseUrl, chromium }) => {
        const browser = await chromium.launch()
        try {
          const page = await browser.newPage()
          await page.goto(`${baseUrl}/#/`)
          await page.locator("#active-loans").waitFor()
          const active = (await page.locator("#active-loans").innerText()).trim()
          const overdue = (await page.locator("#overdue-loans").innerText()).trim()
          return { observation: `Dashboard shows Active loans ${active}, Overdue loans ${overdue}`, verdict: active === "6" ? "reference" : active === "8" && overdue === "2" ? "deviant" : "other" }
        } finally {
          await browser.close()
        }
      },
    },
  ]
}
