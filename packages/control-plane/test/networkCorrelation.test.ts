import { describe, expect, it } from "vitest"
import {
  correlateActionToNetwork,
  detectApiUiMismatches,
  detectOracleDisagreements,
  verifyCrossViewConsistency,
  verifyPersistenceAcrossLevels,
} from "../src/defects/networkCorrelation"
import { emptySignals, type Action, type Observation } from "@uta/core"

function createDummyObs(text: string, location = "https://app.example.com/items"): Observation {
  return {
    snapshotId: "s1",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "test", location, foreground: true },
    nodeCount: 2,
    truncated: false,
    signature: "sig1",
    signals: emptySignals(),
    root: {
      id: "root",
      role: "document",
      enabled: true,
      text,
      children: [
        { id: "msg", role: "text", text, enabled: true, children: [] },
      ],
    },
  }
}

describe("Milestone B: Network-Aware Testing & Deep Persistence Verification", () => {
  const saveAction: Action = {
    type: "tap",
    target: { snapshotId: "s1", elementId: "btn-save" },
  }

  it("correlates action with network requests and detects duplicate requests", () => {
    const signals = {
      ...emptySignals(),
      networkActivity: [
        { url: "https://api.example.com/items", method: "POST", status: 201, requestBody: '{"name":"Item 1"}' },
        { url: "https://api.example.com/items", method: "POST", status: 201, requestBody: '{"name":"Item 1"}' },
      ],
    }

    const correlated = correlateActionToNetwork(saveAction, signals)
    expect(correlated.mutatingRequests.length).toBe(2)
    expect(correlated.hasDuplicates).toBe(true)
    expect(correlated.primaryRequest?.status).toBe(201)
  })

  it("detects silent API failure (Backend 500 error but UI rendered positive confirmation)", () => {
    const preObs = createDummyObs("Form Ready")
    const postObs = {
      ...createDummyObs("Saved successfully! Thank you."),
      signals: {
        ...emptySignals(),
        networkActivity: [
          { url: "https://api.example.com/orders", method: "POST", status: 500, responseBody: '{"error":"DB Down"}' },
        ],
      },
    }

    const defects = detectApiUiMismatches({
      action: saveAction,
      preObs,
      postObs,
    })

    expect(defects.length).toBeGreaterThan(0)
    const mismatch = defects.find(d => d.kind === "api_ui_mismatch")
    expect(mismatch).toBeDefined()
    expect(mismatch?.severity).toBe("critical")
    expect(mismatch?.title).toContain("HTTP 500")
  })

  it("detects API payload value mismatch against UI expected values", () => {
    const preObs = createDummyObs("Edit Product")
    const postObs = {
      ...createDummyObs("Product Details"),
      signals: {
        ...emptySignals(),
        networkActivity: [
          {
            url: "https://api.example.com/products/42",
            method: "PUT",
            status: 200,
            responseBody: JSON.stringify({ name: "Server Altered Widget", price: "99.99" }),
          },
        ],
      },
    }

    const defects = detectApiUiMismatches({
      action: saveAction,
      preObs,
      postObs,
      expectedEntity: { name: "Client Requested Widget", price: "99.99" },
    })

    expect(defects.some(d => d.title.includes("diverges from UI value"))).toBe(true)
  })

  it("detects ignored GraphQL errors when UI reports success", () => {
    const preObs = createDummyObs("Create Lead")
    const postObs = {
      ...createDummyObs("Lead Created Successfully!"),
      signals: {
        ...emptySignals(),
        networkActivity: [
          {
            url: "https://api.example.com/graphql",
            method: "POST",
            status: 200,
            isGraphQL: true,
            graphQLOperationName: "CreateLeadMutation",
            responseBody: JSON.stringify({
              errors: [{ message: "Duplicate email address violates unique constraint" }],
              data: null,
            }),
          },
        ],
      },
    }

    const defects = detectApiUiMismatches({
      action: saveAction,
      preObs,
      postObs,
    })

    expect(defects.some(d => d.kind === "graphql_error_ignored")).toBe(true)
  })

  it("verifies multi-level persistence from immediate UI to reload and backend API", () => {
    const record = { sku: "SKU-500", name: "Premium Widget" }
    const immediateObs = createDummyObs("SKU-500 Premium Widget")
    const revisitedObs = createDummyObs("Products Table: SKU-500 Premium Widget In Stock")
    const refreshedObs = createDummyObs("Products Table: SKU-500 Premium Widget In Stock")
    const apiResponse = {
      url: "https://api.example.com/products/SKU-500",
      method: "GET",
      status: 200,
      responseBody: JSON.stringify({ sku: "SKU-500", name: "Premium Widget" }),
    }

    const report = verifyPersistenceAcrossLevels({
      recordKey: "SKU-500",
      expectedValues: record,
      immediateObs,
      revisitedObs,
      refreshedObs,
      apiResponse,
    })

    expect(report.isDurablyPersisted).toBe(true)
    expect(report.highestLevelAchieved).toBe("api_response")
    expect(report.levels.refresh_reload.achieved).toBe(true)
    expect(report.levels.api_response.achieved).toBe(true)
  })

  it("identifies silent persistence failure when record disappears after page refresh", () => {
    const record = { sku: "SKU-TEMP", name: "Transient Record" }
    const immediateObs = createDummyObs("SKU-TEMP Transient Record")
    // After reload, record vanished!
    const refreshedObs = createDummyObs("Products Table: 0 items found")

    const report = verifyPersistenceAcrossLevels({
      recordKey: "SKU-TEMP",
      expectedValues: record,
      immediateObs,
      refreshedObs,
    })

    expect(report.isDurablyPersisted).toBe(false)
    expect(report.levels.immediate_ui.achieved).toBe(true)
    expect(report.levels.refresh_reload.achieved).toBe(false)
    expect(report.highestLevelAchieved).toBe("immediate_ui")
  })

  it("distinguishes browser client storage from backend DB persistence", () => {
    const record = { id: "ITEM-77", name: "Cached Widget" }
    const immediateObs = createDummyObs("ITEM-77 Cached Widget")

    const report = verifyPersistenceAcrossLevels({
      recordKey: "ITEM-77",
      expectedValues: record,
      immediateObs,
      clientStorageObs: true,
    })

    expect(report.levels.client_storage.achieved).toBe(true)
    expect(report.levels.client_storage.detail).toContain("browser-side storage")
    expect(report.highestLevelAchieved).toBe("client_storage")
  })

  it("detects oracle disagreements when network signals contradict UI presentation", () => {
    const obs = createDummyObs("Order placed successfully! Reference #991")
    obs.signals = {
      ...emptySignals(),
      networkActivity: [
        { url: "https://api.example.com/checkout", method: "POST", status: 503, responseBody: '{"error":"Payment gateway down"}' },
      ],
    }

    const disagreements = detectOracleDisagreements({
      action: saveAction,
      postObs: obs,
    })

    expect(disagreements.length).toBeGreaterThanOrEqual(1)
    expect(disagreements[0]!.kind).toBe("oracle_disagreement")
    expect(disagreements[0]!.title).toContain("Network reported HTTP 503")
  })

  it("detects cross-view inconsistencies between table and detail views", () => {
    const inconsistencies = verifyCrossViewConsistency([
      {
        entityId: "prod-101",
        tableViewValues: { name: "Pro Laptop", price: "$1,299.99" },
        detailViewValues: { name: "Pro Laptop", price: "$0.00" }, // BUG: Divergence!
      },
    ])

    expect(inconsistencies.length).toBe(1)
    expect(inconsistencies[0]!.kind).toBe("cross_view_inconsistency")
    expect(inconsistencies[0]!.title).toContain('differs between Table View ("$1,299.99") and Detail View ("$0.00")')
  })
})
