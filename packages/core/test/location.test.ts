import { describe, expect, it } from "vitest"
import { leadsToCurrentPage, linkDestination, sameLocation, type UiNode } from "../src/ui"

const link = (href?: string): UiNode => ({ id: "l", role: "link", name: "Home", href, enabled: true, children: [] })

describe("page addresses", () => {
  it("treats an empty route as the page itself", () => {
    expect(sameLocation("http://h:4000/#/", "http://h:4000/")).toBe(true)
    expect(sameLocation("http://h:4000/#", "http://h:4000/#/")).toBe(true)
  })

  it("ignores a trailing slash", () => {
    expect(sameLocation("http://h:4000/#/loans/", "http://h:4000/#/loans")).toBe(true)
    expect(sameLocation("http://h:4000/app/", "http://h:4000/app")).toBe(true)
  })

  it("distinguishes other routes, paths, queries, origins and ports", () => {
    const page = "http://h:4000/#/loans"
    for (const other of ["http://h:4000/#/members", "http://h:4000/loans", "http://h:4000/#/loans?page=2", "http://other:4000/#/loans", "http://h:4001/#/loans"]) {
      expect(sameLocation(page, other), other).toBe(false)
    }
  })

  it("is false for text that is not an address", () => {
    expect(sameLocation("com.example/.Main", "com.example/.Main")).toBe(false)
    expect(sameLocation("not a url", "http://h/")).toBe(false)
  })

  it("resolves a relative link against the page it was found on", () => {
    expect(linkDestination(link("#/loans"), "http://h:4000/#/")).toBe("http://h:4000/#/loans")
    expect(linkDestination(link("../loans"), "http://h:4000/#/")).toBe("http://h:4000/loans")
    expect(linkDestination(link(), "http://h:4000/#/")).toBeUndefined()
  })

  it("knows a control that leads to the page it sits on", () => {
    expect(leadsToCurrentPage(link("http://h:4000/#/"), "http://h:4000/#/")).toBe(true)
    expect(leadsToCurrentPage(link("#"), "http://h:4000/#/")).toBe(true)
    expect(leadsToCurrentPage(link("#/loans"), "http://h:4000/#/")).toBe(false)
    // A control that does not say where it leads cannot be known to lead here.
    expect(leadsToCurrentPage(link(), "http://h:4000/#/")).toBe(false)
    // Not a web address.
    expect(leadsToCurrentPage(link("#/"), undefined)).toBe(false)
    expect(leadsToCurrentPage(link("com.example/.Main"), "com.example/.Main")).toBe(false)
  })
})
