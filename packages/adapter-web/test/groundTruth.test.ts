import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { parseGroundTruthApps, requireGroundTruth } from "./groundTruth"

// Parser input only. The names are deliberately nothing like a benchmark's: real labels come
// from the authored ground-truth files, never from a test like this one.
const DOCUMENT = `{
  "applications": [
    { "appId": "parser-app-1", "defects": [
      { "defectId": "d-1", "kind": "label_kind_one", "title": "extra fields are ignored" },
      { "kind": "label_kind_two" }
    ] },
    { "appId": "parser-control", "defects": [] }
  ]
}`

describe("groundTruth", () => {
  describe("requireGroundTruth", () => {
    it("fails with [BLOCKED] when the authored file is absent", () => {
      const missing = join(tempDir("uta-gt-"), "absent.json")
      expect(() => requireGroundTruth(missing, "Example benchmark"))
        .toThrow(/^\[BLOCKED\] ground truth not found: .*absent\.json\n/)
      expect(() => requireGroundTruth(missing, "Example benchmark")).toThrow(/Restore the file to run it/)
    })
  })

  describe("parseGroundTruthApps", () => {
    it("reads applications, their labels, and an explicit empty list as a healthy control", () => {
      expect(parseGroundTruthApps(DOCUMENT, "Example benchmark", "defects")).toEqual([
        {
          appId: "parser-app-1",
          seededDefects: [
            { defectId: "d-1", kind: "label_kind_one" },
            { defectId: "parser-app-1#1", kind: "label_kind_two" },
          ],
        },
        { appId: "parser-control", seededDefects: [] },
      ])
    })

    it("refuses a file whose shape it does not understand, instead of guessing", () => {
      const cases: Array<[string, string, string]> = [
        ["invalid JSON", "{", "defects"],
        ["no applications array", JSON.stringify({ apps: [] }), "defects"],
        ["application without appId", JSON.stringify({ applications: [{ defects: [] }] }), "defects"],
        ["wrong defects field name", JSON.stringify({ applications: [{ appId: "parser-app-1", seededDefects: [] }] }), "defects"],
        ["defects not a list", JSON.stringify({ applications: [{ appId: "parser-app-1", defects: "none" }] }), "defects"],
        ["label without kind", JSON.stringify({ applications: [{ appId: "parser-app-1", defects: [{ defectId: "d-1" }] }] }), "defects"],
        ["label with blank kind", JSON.stringify({ applications: [{ appId: "parser-app-1", defects: [{ kind: " " }] }] }), "defects"],
      ]
      for (const [name, raw, field] of cases) {
        expect(() => parseGroundTruthApps(raw, "Example benchmark", field), name).toThrow(/^\[BLOCKED\] Example benchmark: the ground truth cannot be read/)
      }
    })

    it("names the application and field it is missing", () => {
      expect(() => parseGroundTruthApps(
        JSON.stringify({ applications: [{ appId: "parser-app-1", defects: [{ kind: "label_kind_one" }, {}] }] }),
        "Example benchmark",
        "defects",
      )).toThrow(/defect #2 of application "parser-app-1" has no kind/)
      expect(() => parseGroundTruthApps(
        JSON.stringify({ applications: [{ appId: "parser-app-1" }] }),
        "Example benchmark",
        "defects",
      )).toThrow(/application "parser-app-1" has no `defects` array \(use \[\] for a healthy control\)/)
    })
  })
})
