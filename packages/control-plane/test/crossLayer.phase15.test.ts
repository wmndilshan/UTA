import { describe, expect, it } from "vitest"
import { analyzeCrossLayer, apiResultsToFindings } from "../src/api/crossLayer"
import type { Action, Observation } from "@uta/core"
import { emptySignals } from "@uta/core"
import type { ApiTestResult } from "@uta/tools"

function obs(overrides: Partial<Observation> = {}): Observation {
  return {
    snapshotId: "s1",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "http://127.0.0.1", foreground: true, title: "Phase15 Shop" },
    root: {
      id: "root",
      role: "document",
      name: "doc",
      enabled: true,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      children: [
        { id: "t", role: "status", name: "Saved successfully", enabled: true, bounds: { x: 0, y: 0, width: 10, height: 10 }, children: [] },
      ],
    },
    signature: "sig",
    nodeCount: 2,
    truncated: false,
    signals: emptySignals(),
    ...overrides,
  }
}

describe("Phase 15 cross-layer correlation", () => {
  it("flags UI success with failed mutating API", () => {
    const action: Action = {
      type: "tap",
      target: { snapshotId: "s1", elementId: "save" },
    }
    const post = obs({
      signals: {
        ...emptySignals(),
        dialogs: ["Saved successfully"],
        networkActivity: [
          {
            url: "http://127.0.0.1/api/items",
            method: "POST",
            status: 500,
            timestamp: new Date().toISOString(),
          },
        ],
      },
    })
    const result = analyzeCrossLayer({
      action,
      preObs: obs(),
      postObs: post,
      signals: post.signals,
    })
    expect(result.findings.some(f => f.kind === "ui_success_api_fail" && f.confidence === "CONFIRMED")).toBe(true)
  })

  it("maps failed API results into findings without inventing healthy defects", () => {
    const results: ApiTestResult[] = [
      {
        test: {
          id: "1",
          title: "ok",
          method: "GET",
          path: "/health",
          mutating: false,
          rationale: "x",
        },
        status: "passed",
        confidence: "CONFIRMED",
        detail: "HTTP 200",
      },
      {
        test: {
          id: "2",
          title: "bad total",
          method: "POST",
          path: "/api/quote",
          mutating: true,
          rationale: "x",
        },
        status: "failed",
        confidence: "CONFIRMED",
        detail: "arithmetic invariant broken",
      },
    ]
    const findings = apiResultsToFindings(results)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.kind).toBe("api_contract")
  })
})
