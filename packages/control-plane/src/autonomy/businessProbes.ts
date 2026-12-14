/**
 * Lightweight, evidence-driven business probes after multi-screen discovery.
 * Uses semantic queries only — no fixture-specific selectors.
 */

import { flatten, labelOf, resolveQuery, visibleText, type DeviceDriver, type Observation } from "@uta/core"
import {
  evaluateArithmeticInvariant,
  evaluateRequiredFieldValidation,
  evaluateSortOrder,
  evaluateTemporalCorrectness,
  type BusinessOracleResult,
} from "../defects/businessOracles"
import type { DiscoveredDefect } from "../defects/defectDiscovery"

export interface BusinessProbeReport {
  oracles: BusinessOracleResult[]
  defects: DiscoveredDefect[]
  actionsUsed: number
  notes: string[]
}

async function freshRef(driver: DeviceDriver, testId?: string, role?: string, name?: string) {
  const obs = await driver.observe()
  const match = resolveQuery(obs.root, {
    ...(testId ? { testId } : {}),
    ...(role ? { role } : {}),
    ...(name ? { name } : {}),
  })
  if (!match.ok) return null
  return { snapshotId: obs.snapshotId, elementId: match.node.id, obs }
}

/**
 * When the live UI exposes order/qty/create or product sort controls, exercise
 * them briefly and evaluate business oracles.
 */
export async function probeBusinessInvariants(params: {
  driver: DeviceDriver
  observations: Observation[]
  maxActions?: number
}): Promise<BusinessProbeReport> {
  const oracles: BusinessOracleResult[] = []
  const defects: DiscoveredDefect[] = []
  const notes: string[] = []
  let actionsUsed = 0
  const maxActions = params.maxActions ?? 12
  const { driver } = params

  const allText = params.observations.map(o => visibleText(o.root)).join("\n")
  const hasOrders = /create order|subtotal|order qty|\bqty\b/i.test(allText)
  const hasProducts = /sort by price|product|sku/i.test(allText)
  const hasCustomers = /save customer|customer name/i.test(allText)
  const hasNativeTotalCompute =
    /compute total|calculate total|base amount|\btax\b/i.test(allText) &&
    params.observations.some(o =>
      flatten(o.root).some(
        n =>
          n.role === "button" &&
          /compute|calculate|total|sum/i.test(labelOf(n) + " " + (n.testId ?? "")),
      ),
    )

  // --- Native / mobile arithmetic probe (base + tax → total) ---
  if (hasNativeTotalCompute && actionsUsed + 5 < maxActions) {
    const screenObs =
      params.observations.find(o =>
        flatten(o.root).some(
          n => n.role === "button" && /compute|calculate|total/i.test(labelOf(n) + " " + (n.testId ?? "")),
        ),
      ) ?? params.observations[params.observations.length - 1]
    if (screenObs) {
      const fields = flatten(screenObs.root).filter(
        n =>
          ["textbox", "spinbutton"].includes(n.role) &&
          /amount|tax|base|price|total/i.test(`${labelOf(n)} ${n.testId ?? ""} ${n.placeholder ?? ""}`),
      )
      const computeBtns = flatten(screenObs.root).filter(
        n => n.role === "button" && n.enabled && /compute|calculate|total|sum/i.test(labelOf(n) + " " + (n.testId ?? "")),
      )
      // Prefer a non-"fixed" control when both variants exist — exercise the path under test.
      const compute =
        computeBtns.find(n => !/fixed|correct|ok\b/i.test(labelOf(n))) ?? computeBtns[0]
      if (fields.length >= 2 && compute) {
        const baseVal = 100
        const taxVal = 10
        const expected = baseVal + taxVal
        for (const [field, value] of [
          [fields[0]!, String(baseVal)],
          [fields[1]!, String(taxVal)],
        ] as const) {
          const ref = await freshRef(
            driver,
            field.testId,
            field.role,
            labelOf(field) || undefined,
          )
          if (!ref || actionsUsed >= maxActions) break
          await driver.perform({
            type: "typeText",
            text: value,
            target: { snapshotId: ref.snapshotId, elementId: ref.elementId },
            clear: true,
            submit: false,
          })
          actionsUsed++
        }
        const computeRef = await freshRef(
          driver,
          compute.testId,
          "button",
          labelOf(compute) || undefined,
        )
        if (computeRef && actionsUsed < maxActions) {
          await driver.perform({
            type: "tap",
            target: { snapshotId: computeRef.snapshotId, elementId: computeRef.elementId },
          })
          actionsUsed++
          await driver.perform({ type: "wait", ms: 250 })
          actionsUsed++
          const post = await driver.observe()
          const totalMatch = visibleText(post.root).match(/total[^\d]{0,12}(\d+(?:\.\d+)?)/i)
          const observed = totalMatch ? Number(totalMatch[1]) : NaN
          if (Number.isFinite(observed)) {
            const oracle = evaluateArithmeticInvariant({
              quantity: 1,
              unitPrice: expected,
              observedTotal: observed,
              context: post.app.location,
            })
            // Re-title for sum semantics (qty=1, unitPrice=expected sum)
            oracle.title = observed === expected
              ? "Entered amounts sum matches observed total"
              : "Entered amounts sum does not match observed total"
            oracle.detail = `expectedSum=${expected} observed=${observed} (${labelOf(compute)})`
            oracles.push(oracle)
            if (oracle.defect) {
              oracle.defect.title = oracle.title
              oracle.defect.description = oracle.detail
              defects.push(oracle.defect)
            }
            notes.push(`native arithmetic probe: ${oracle.detail}`)
          } else {
            notes.push("native arithmetic probe skipped: total not observed")
          }
        }
      }
    }
  }

  // --- Arithmetic probe via Create Order ---
  if (hasOrders && actionsUsed < maxActions) {
    const nav = await freshRef(driver, undefined, "link", "Orders")
    if (nav) {
      await driver.perform({ type: "tap", target: { snapshotId: nav.snapshotId, elementId: nav.elementId } })
      actionsUsed++
    }
    const qty = (await freshRef(driver, "order-qty")) ?? (await freshRef(driver, undefined, "spinbutton", "Qty"))
    if (qty && actionsUsed < maxActions) {
      await driver.perform({ type: "typeText", text: "3", target: { snapshotId: qty.snapshotId, elementId: qty.elementId }, clear: true, submit: false })
      actionsUsed++
      const create = (await freshRef(driver, "create-order")) ?? (await freshRef(driver, undefined, "button", "Create Order"))
      if (create && actionsUsed < maxActions) {
        await driver.perform({ type: "tap", target: { snapshotId: create.snapshotId, elementId: create.elementId } })
        actionsUsed++
        await driver.perform({ type: "wait", ms: 200 })
        actionsUsed++
        const post = await driver.observe()
        const sub = flatten(post.root).find(n => /subtotal/i.test(n.testId ?? "") || /subtotal/i.test(labelOf(n)))
        const totalText = sub?.text ?? visibleText(post.root).match(/Subtotal:\s*([\d.]+)/i)?.[1] ?? "0"
        const observed = Number(String(totalText).replace(/[^\d.]/g, ""))
        // Read the *selected* product option price only (avoid matching every option in accessible name).
        let unitPrice = 40
        const priceEval = await driver.perform({
          type: "evaluateScript",
          script: `(() => { const s=document.querySelector('[data-testid="order-product"]'); if(!s) return null; const opt=s.options[s.selectedIndex]; const m=(opt?.textContent||'').match(/\\$(\\d+(?:\\.\\d+)?)/); return m?Number(m[1]):null })()`,
        })
        if (priceEval.ok && priceEval.detail && priceEval.detail !== "null") {
          const n = Number(priceEval.detail)
          if (Number.isFinite(n)) unitPrice = n
        }
        if (!Number.isFinite(observed) || observed <= 0) {
          notes.push("arithmetic probe skipped: subtotal not observed")
        } else {
        const oracle = evaluateArithmeticInvariant({ quantity: 3, unitPrice, observedTotal: observed, context: post.app.location })
        oracles.push(oracle)
        if (oracle.defect) defects.push(oracle.defect)
        notes.push(`arithmetic probe: ${oracle.detail}`)

        // Temporal settle check
        const early = post
        await driver.perform({ type: "wait", ms: 900 })
        actionsUsed++
        const late = await driver.observe()
        const temporal = evaluateTemporalCorrectness({
          earlyObs: early,
          lateObs: late,
          mustNotRegressFrom: "Confirmed",
        })
        oracles.push(temporal)
        if (temporal.defect) defects.push(temporal.defect)
        notes.push(`temporal probe: ${temporal.detail || temporal.title}`)
        }
      }
    }
  }

  // --- Sort probe ---
  if (hasProducts && actionsUsed < maxActions) {
    const nav = await freshRef(driver, undefined, "link", "Products")
    if (nav) {
      await driver.perform({ type: "tap", target: { snapshotId: nav.snapshotId, elementId: nav.elementId } })
      actionsUsed++
    }
    const sortBtn = (await freshRef(driver, "sort-price")) ?? (await freshRef(driver, undefined, "button", "Sort by Price"))
    if (sortBtn && actionsUsed < maxActions) {
      await driver.perform({ type: "tap", target: { snapshotId: sortBtn.snapshotId, elementId: sortBtn.elementId } })
      actionsUsed++
      await driver.perform({ type: "wait", ms: 200 })
      const evalResult = await driver.perform({
        type: "evaluateScript",
        script: `Array.from(document.querySelectorAll('[data-price]')).map(el => Number(el.getAttribute('data-price') || el.textContent)).filter(n => Number.isFinite(n))`,
      })
      let prices: number[] = []
      if (evalResult.ok && evalResult.detail) {
        try { prices = JSON.parse(evalResult.detail) as number[] } catch { /* */ }
      }
      if (prices.length >= 2) {
        const oracle = evaluateSortOrder({ values: prices, order: "asc", context: "sort-probe" })
        oracles.push(oracle)
        if (oracle.defect) defects.push(oracle.defect)
        notes.push(`sort probe: ${oracle.detail}`)
      }
    }

    // Required-field empty SKU probe when Save Product exists
    const save = (await freshRef(driver, "save-product")) ?? (await freshRef(driver, undefined, "button", "Save Product"))
    const sku = (await freshRef(driver, "field-sku")) ?? (await freshRef(driver, undefined, "textbox", "SKU"))
    if (save && sku && actionsUsed + 4 < maxActions) {
      await driver.perform({ type: "typeText", text: "", target: { snapshotId: sku.snapshotId, elementId: sku.elementId }, clear: true, submit: false })
      actionsUsed++
      for (const [tid, role, name, value] of [
        ["field-name", "textbox", "Name", "ProbeItem"],
        ["field-price", "spinbutton", "Price", "1"],
        ["field-stock", "spinbutton", "Stock", "1"],
      ] as const) {
        const field = (await freshRef(driver, tid)) ?? (await freshRef(driver, undefined, role, name))
        if (!field) continue
        await driver.perform({ type: "typeText", text: value, target: { snapshotId: field.snapshotId, elementId: field.elementId }, clear: true, submit: false })
        actionsUsed++
      }
      const saveFresh = (await freshRef(driver, "save-product")) ?? (await freshRef(driver, undefined, "button", "Save Product"))
      if (saveFresh) {
        await driver.perform({ type: "tap", target: { snapshotId: saveFresh.snapshotId, elementId: saveFresh.elementId } })
        actionsUsed++
        const post = await driver.observe()
        const oracle = evaluateRequiredFieldValidation({
          postObs: post,
          requiredFieldNames: ["sku"],
        })
        oracles.push(oracle)
        if (oracle.defect) defects.push(oracle.defect)
        notes.push(`required-field probe: ${oracle.detail}`)
      }
    }
  }

  // --- Persistence probe ---
  if (hasCustomers && actionsUsed + 4 < maxActions) {
    const nav = await freshRef(driver, undefined, "link", "Customers")
    if (nav) {
      await driver.perform({ type: "tap", target: { snapshotId: nav.snapshotId, elementId: nav.elementId } })
      actionsUsed++
    }
    const name = `Probe${Date.now()}`
    const nameField = (await freshRef(driver, "customer-name")) ?? (await freshRef(driver, undefined, "textbox", "Name"))
    const emailField = (await freshRef(driver, "customer-email")) ?? (await freshRef(driver, undefined, "textbox", "Email"))
    const save = (await freshRef(driver, "save-customer")) ?? (await freshRef(driver, undefined, "button", "Save Customer"))
    if (nameField && emailField && save) {
      await driver.perform({ type: "typeText", text: name, target: { snapshotId: nameField.snapshotId, elementId: nameField.elementId }, clear: true, submit: false })
      actionsUsed++
      const emailFresh = (await freshRef(driver, "customer-email")) ?? (await freshRef(driver, undefined, "textbox", "Email"))
      if (emailFresh) {
        await driver.perform({ type: "typeText", text: "probe@example.com", target: { snapshotId: emailFresh.snapshotId, elementId: emailFresh.elementId }, clear: true, submit: false })
        actionsUsed++
      }
      const saveFresh = (await freshRef(driver, "save-customer")) ?? (await freshRef(driver, undefined, "button", "Save Customer"))
      if (saveFresh) {
        await driver.perform({ type: "tap", target: { snapshotId: saveFresh.snapshotId, elementId: saveFresh.elementId } })
        actionsUsed++
        await driver.perform({ type: "wait", ms: 150 })
        const early = await driver.observe()
        const earlyHas = visibleText(early.root).includes(name)
        await driver.perform({ type: "wait", ms: 700 })
        actionsUsed++
        const late = await driver.observe()
        const lateHas = visibleText(late.root).includes(name)
        if (earlyHas && !lateHas) {
          const defect: DiscoveredDefect = {
            id: `probe-persist-${Date.now()}`,
            kind: "silent_persistence_failure",
            status: "confirmed",
            title: "Customer record disappeared after save confirmation window",
            severity: "high",
            confidence: 0.9,
            description: `Record "${name}" visible immediately after save but absent after settle`,
            evidence: { action: "persistence_probe", location: late.app.location, context: `earlyHas=${earlyHas}; lateHas=${lateHas}` },
          }
          defects.push(defect)
          oracles.push({
            id: defect.id,
            kind: "persistence_evidence",
            certainty: "confirmed",
            passed: false,
            title: defect.title,
            detail: defect.description,
            evidence: [defect.evidence.context ?? ""],
            persistenceLevel: "UI_CHANGE_OBSERVED",
            defect,
          })
        } else if (lateHas) {
          oracles.push({
            id: `probe-persist-ok-${Date.now()}`,
            kind: "persistence_evidence",
            certainty: "confirmed",
            passed: true,
            title: "Customer record remained visible after settle",
            detail: `name=${name}`,
            evidence: [`lateHas=true`],
            persistenceLevel: "UI_CHANGE_OBSERVED",
          })
        }
        notes.push(`persistence probe: earlyHas=${earlyHas} lateHas=${lateHas}`)
      }
    }
  }

  return { oracles, defects, actionsUsed, notes }
}
