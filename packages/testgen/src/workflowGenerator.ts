import {
  TestCase,
  type Assertion,
  type ElementQuery,
  type Platform,
  type TestCaseInput,
  type TestStep,
  type UiNode,
  type FormRule,
  flatten,
  isInteractive,
  labelOf,
} from "@uta/core"
import { extractFormFieldsFromNode } from "./formIntelligence"
import { TestDataGenerator } from "./testDataGenerator"
import type { DiscoveredFeature, FeatureDiscoveryResult } from "./featureDiscovery"

export interface WorkflowGenerationOptions {
  platform: Platform
  dataGenerator?: TestDataGenerator
  appId?: string
  disposableEnv?: boolean
  rootNode?: UiNode
  /** A sign-in that is known to work; without one no valid-login case is generated. */
  credentials?: { username: string; password: string; successText: string }
}

export interface GeneratedWorkflowSuite {
  crudCases: TestCase[]
  searchFilterCases: TestCase[]
  sortingCases: TestCase[]
  authCases: TestCase[]
  negativeCases: TestCase[]
  allCases: TestCase[]
}

function hasAuthenticationWorkflowEvidence(rootNode: UiNode | undefined): boolean {
  if (!rootNode) return true // Preserve source/model-driven generation when no live UI is supplied.
  const nodes = flatten(rootNode)
  const hasPassword = nodes.some(node =>
    isField(node) && (node.nativeClass?.toLowerCase().includes("password") || /password|passcode|pin/i.test(labelOf(node))),
  )
  const hasIdentity = nodes.some(node =>
    isField(node) && /email|e-mail|username|user name|user id|login/i.test(labelOf(node)),
  )
  const hasSubmit = nodes.some(node =>
    isInteractive(node) && /sign[ -]?in|log[ -]?in|authenticate|continue/i.test(labelOf(node)),
  )
  return hasPassword && hasIdentity && hasSubmit
}

function isField(node: UiNode): boolean {
  return ["textbox", "searchbox", "spinbutton", "combobox"].includes(node.role)
}

/** The observed form with the most to fill in, if the screen shows one. */
export function observedForm(root: UiNode): UiNode | undefined {
  return flatten(root)
    .filter(node => node.role === "form")
    .map(form => ({ form, fields: extractFormFieldsFromNode(form).length }))
    .filter(entry => entry.fields > 0)
    .sort((a, b) => b.fields - a.fields)[0]?.form
}

/**
 * The control that sends a form: one labelled like a submit button, or the only button inside
 * the form. A form whose sending control cannot be told apart yields none.
 */
export function findSubmitButton(within: UiNode): UiNode | undefined {
  const buttons = flatten(within).filter(node => node.role === "button" && node.enabled)
  if (buttons.length === 1) return buttons[0]
  return buttons.find(node =>
    /^(save|submit|create|add|apply|send|confirm|ok|register|sign up|book|order|update|post|publish)\b/i.test(labelOf(node).trim()),
  )
}

/**
 * A search term taken from the rows the screen shows, and a second one that a correct search
 * must filter out. Nothing is invented: with fewer than two distinct row labels there is nothing
 * to look for.
 */
export function observedSearchTerms(root: UiNode): { keyword: string; excluded: string } | undefined {
  const labels: string[] = []
  for (const row of flatten(root).filter(node => node.role === "row")) {
    const first = row.children.find(node => node.role === "cell" || node.role === "gridcell")
    const label = first ? labelOf(first).trim() : ""
    if (label && label.length <= 60 && !labels.includes(label)) labels.push(label)
  }
  const [keyword, excluded] = labels
  return keyword && excluded ? { keyword, excluded } : undefined
}

/**
 * Autonomous Business Workflow Generator.
 * Synthesizes executable end-to-end business journeys: CRUD, Search & Filtering,
 * Sorting, Authentication, and Negative Constraint Validation.
 */
export function generateBusinessWorkflows(
  discovery: FeatureDiscoveryResult,
  options: WorkflowGenerationOptions
): GeneratedWorkflowSuite {
  const dataGen = options.dataGenerator ?? new TestDataGenerator(101)
  const platform = options.platform

  const crudCases: TestCase[] = []
  const searchFilterCases: TestCase[] = []
  const sortingCases: TestCase[] = []
  const authCases: TestCase[] = []
  const negativeCases: TestCase[] = []

  const crudFeature = discovery.features.find(f => f.category === "crud" || f.category === "forms")
  const tableFeature = discovery.features.find(f => f.category === "tables")
  const searchFeature = discovery.features.find(f => f.category === "search_filter")
  const authFeature = discovery.features.find(f => f.category === "auth")

  // Extract form fields from the observed form, or build canonical fields when no live UI is supplied
  const form = options.rootNode ? observedForm(options.rootNode) : undefined
  const fields: FormRule[] = options.rootNode
    ? extractFormFieldsFromNode(form ?? options.rootNode).filter(field => field.type !== "select" && field.type !== "checkbox")
    : [
        { fieldId: "sku", name: "SKU", type: "text", required: true, provenance: "observed" },
        { fieldId: "name", name: "Product Name", type: "text", required: true, provenance: "observed" },
        { fieldId: "price", name: "Price", type: "number", required: true, provenance: "observed" },
        { fieldId: "category", name: "Category", type: "text", required: false, provenance: "observed" },
      ]

  // ==========================================
  // 1. CRUD WORKFLOWS
  // ==========================================
  // The control that sends the form, taken from the live UI. Without a live UI the canonical
  // "Save" is kept; with one that shows no sendable control there is no create case to make.
  const submit = options.rootNode ? (form ? findSubmitButton(form) : findSubmitButton(options.rootNode)) : undefined
  const submitLabel = options.rootNode ? (submit ? labelOf(submit).trim() : undefined) : "Save"
  if (submitLabel && (crudFeature || fields.length > 0)) {
    const generatedValues: Record<string, string> = {}
    for (const field of fields) {
      generatedValues[field.fieldId] = dataGen.valueForField(field.name || field.fieldId, field.type, "valid")
    }

    // Unique record identifier
    const recordKey = generatedValues["sku"] || generatedValues["title"] || generatedValues["name"] || `ITEM-${Math.floor(Math.random() * 9000) + 1000}`
    if (!generatedValues["sku"] && !generatedValues["name"] && fields[0]) {
      generatedValues[fields[0].fieldId] = recordKey
    }

    const createSteps: TestStep[] = []
    // Step A: Fill fields
    for (const field of fields) {
      const val = generatedValues[field.fieldId]!
      const query: ElementQuery = {
        role: (field.type === "number" ? "spinbutton" : "textbox") as any,
        name: field.name,
      }

      createSteps.push({
        action: `Enter "${val}" into ${field.name || field.fieldId}`,
        do: {
          type: "typeText",
          text: val,
          target: query,
          clear: true,
          submit: false,
        },
      })
    }

    // Step B: Submit form
    createSteps.push({
      action: `Tap "${submitLabel}" to submit`,
      do: {
        type: "tap",
        target: { role: "button", name: submitLabel },
      },
      expect: [
        { kind: "noCrash" },
        {
          kind: "recordPersisted",
          query: { role: "row" },
          expectedValues: generatedValues,
        },
      ],
    })

    const createCaseInput: TestCaseInput = {
      key: "CRUD-01-CREATE-VERIFY",
      title: `Create new entity "${recordKey}" and verify storage persistence`,
      platforms: [platform],
      tags: ["crud", "create", "forms", "persistence", "business-workflow"],
      setup: { launch: false },
      steps: createSteps,
      invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
      source: "explore",
    }
    crudCases.push(TestCase.parse(createCaseInput))

    // Update Workflow
    const updatedPrice = "89.99"
    const updateSteps: TestStep[] = [
      {
        action: `Locate created record "${recordKey}" and initiate edit`,
        do: {
          type: "tap",
          target: { role: "button", text: "Edit" },
        },
      },
      {
        action: `Update price to "${updatedPrice}"`,
        do: {
          type: "typeText",
          text: updatedPrice,
          target: { role: "spinbutton" },
          clear: true,
          submit: false,
        },
      },
      {
        action: "Save updated changes",
        do: {
          type: "tap",
          target: { role: "button", name: submitLabel },
        },
        expect: [
          {
            kind: "recordPersisted",
            query: { role: "row" },
            expectedValues: { ...generatedValues, price: updatedPrice },
          },
        ],
      },
    ]

    crudCases.push(
      TestCase.parse({
        key: "CRUD-02-UPDATE-VERIFY",
        title: `Update entity "${recordKey}" and verify field change persistence`,
        platforms: [platform],
        tags: ["crud", "update", "persistence", "business-workflow"],
        setup: { launch: false },
        steps: updateSteps,
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )

    // Delete Workflow (Only in disposable test environment)
    if (options.disposableEnv ?? true) {
      crudCases.push(
        TestCase.parse({
          key: "CRUD-03-DELETE-VERIFY",
          title: `Safely delete test-created entity "${recordKey}" and verify removal`,
          platforms: [platform],
          tags: ["crud", "delete", "cleanup", "business-workflow"],
          setup: { launch: false },
          steps: [
            {
              action: `Click Delete for test entity "${recordKey}"`,
              do: {
                type: "tap",
                target: { role: "button", text: "Delete" },
              },
            },
            {
              action: "Confirm deletion if prompt appears",
              do: {
                type: "tap",
                target: { role: "button", text: "Confirm" },
              },
              expect: [
                {
                  kind: "notVisible",
                  query: { text: recordKey },
                },
              ],
            },
          ],
          invariants: [{ kind: "noCrash" }],
          source: "explore",
        })
      )
    }
  }

  // ==========================================
  // 2. SEARCH AND FILTER WORKFLOWS
  // ==========================================
  // A keyword to look for comes from the rows on the screen; with no live UI the sample terms stay.
  const searchTerms = options.rootNode ? observedSearchTerms(options.rootNode) : { keyword: "Laptop", excluded: "Software" }
  if ((searchFeature || tableFeature) && searchTerms) {
    const { keyword, excluded } = searchTerms
    searchFilterCases.push(
      TestCase.parse({
        key: "SEARCH-01-KEYWORD",
        title: "Search catalog by keyword and verify search completeness",
        platforms: [platform],
        tags: ["search", "completeness", "business-workflow"],
        setup: { launch: false },
        steps: [
          {
            action: `Search for "${keyword}"`,
            do: {
              type: "typeText",
              text: keyword,
              target: { role: "searchbox" },
            },
            expect: [
              {
                kind: "searchCompleteness",
                query: { role: "row" },
                expectedMatches: [keyword],
                excludedMatches: [excluded],
              },
            ],
          },
          {
            action: "Clear search query and verify catalog recovery",
            do: {
              type: "typeText",
              text: "",
              target: { role: "searchbox" },
            },
            expect: [
              {
                kind: "elementCount",
                query: { role: "row" },
                min: 2,
              },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )

    searchFilterCases.push(
      TestCase.parse({
        key: "SEARCH-02-CATEGORY-FILTER",
        title: "Filter catalog by category and verify matching row exclusion",
        platforms: [platform],
        tags: ["filter", "category", "business-workflow"],
        setup: { launch: false },
        steps: [
          {
            action: 'Select category filter "Hardware"',
            do: {
              type: "tap",
              target: { role: "combobox", text: "Category" },
            },
            expect: [
              {
                kind: "tableFiltered",
                query: { role: "row" },
                text: "Hardware",
                minRows: 1,
              },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )
  }

  // ==========================================
  // 3. SORTING WORKFLOWS
  // ==========================================
  if (tableFeature) {
    sortingCases.push(
      TestCase.parse({
        key: "SORT-01-NUMERIC-PRICE",
        title: "Toggle price sorting and verify numeric ordering (asc & desc)",
        platforms: [platform],
        tags: ["sorting", "numeric", "table", "business-workflow"],
        setup: { launch: false },
        steps: [
          {
            action: 'Click "Price" column header to sort ascending',
            do: {
              type: "tap",
              target: { role: "columnheader", text: "Price" },
            },
            expect: [
              {
                kind: "tableSorted",
                query: { role: "cell" },
                numeric: true,
                order: "asc",
              },
            ],
          },
          {
            action: 'Click "Price" column header again to sort descending',
            do: {
              type: "tap",
              target: { role: "columnheader", text: "Price" },
            },
            expect: [
              {
                kind: "tableSorted",
                query: { role: "cell" },
                numeric: true,
                order: "desc",
              },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )
  }

  // ==========================================
  // 4. AUTHENTICATION WORKFLOWS
  // ==========================================
  if (authFeature && hasAuthenticationWorkflowEvidence(options.rootNode)) {
    // A valid sign-in can only be tested with credentials the user supplied. An invented pair sent
    // to a real sign-in form tests nothing, fails by construction and can lock an account.
    if (options.credentials) {
      const { username, password, successText } = options.credentials
      authCases.push(
        TestCase.parse({
          key: "AUTH-01-VALID-LOGIN",
          title: "Authenticate with valid test credentials and verify session activation",
          platforms: [platform],
          tags: ["auth", "login", "session"],
          setup: { launch: false },
          steps: [
            {
              action: "Enter valid username/email",
              do: {
                type: "typeText",
                text: username,
                target: { role: "textbox", text: "Email" },
              },
            },
            {
              action: "Enter valid password",
              do: {
                type: "typeText",
                text: password,
                target: { role: "textbox", text: "Password" },
              },
            },
            {
              action: 'Tap "Sign In" button',
              do: {
                type: "tap",
                target: { role: "button", text: "Sign In" },
              },
              expect: [
                { kind: "textContains", text: successText },
                { kind: "noCrash" },
              ],
            },
          ],
          invariants: [{ kind: "noCrash" }],
          source: "explore",
        })
      )
    }

    authCases.push(
      TestCase.parse({
        key: "AUTH-02-INVALID-PASSWORD",
        title: "Reject authentication on incorrect credentials with error feedback",
        platforms: [platform],
        tags: ["auth", "negative", "security"],
        setup: { launch: false },
        steps: [
          {
            action: "Enter valid email with bad password",
            do: {
              type: "typeText",
              text: "admin@enterprise.test",
              target: { role: "textbox", text: "Email" },
            },
          },
          {
            action: "Enter incorrect password",
            do: {
              type: "typeText",
              text: "WrongPassword999!",
              target: { role: "textbox", text: "Password" },
            },
          },
          {
            action: 'Tap "Sign In"',
            do: {
              type: "tap",
              target: { role: "button", text: "Sign In" },
            },
            expect: [
              { kind: "textContains", text: "Invalid" },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )
  }

  // ==========================================
  // 5. NEGATIVE AND BOUNDARY VALIDATION
  // ==========================================
  if (crudFeature || fields.length > 0) {
    negativeCases.push(
      TestCase.parse({
        key: "NEG-01-EMPTY-REQUIRED",
        title: "Enforce required validation on empty form submission",
        platforms: [platform],
        tags: ["negative", "validation", "form"],
        setup: { launch: false },
        steps: [
          {
            action: "Submit empty form",
            do: {
              type: "tap",
              target: { role: "button", text: "Save" },
            },
            expect: [
              {
                kind: "fieldInvalid",
                query: { role: "textbox" },
              },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )

    negativeCases.push(
      TestCase.parse({
        key: "NEG-02-NUMERIC-BOUNDARY-REJECTION",
        title: "Reject illegal negative numeric values and prevent validation bypass",
        platforms: [platform],
        tags: ["negative", "boundary", "validation"],
        setup: { launch: false },
        steps: [
          {
            action: 'Enter negative price "-50.00"',
            do: {
              type: "typeText",
              text: "-50.00",
              target: { role: "spinbutton" },
            },
          },
          {
            action: "Attempt submission of negative price",
            do: {
              type: "tap",
              target: { role: "button", text: "Save" },
            },
            expect: [
              {
                kind: "fieldInvalid",
                query: { role: "spinbutton" },
              },
              {
                kind: "notVisible",
                query: { text: "Saved successfully" },
              },
            ],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "explore",
      })
    )
  }

  const allCases = [
    ...crudCases,
    ...searchFilterCases,
    ...sortingCases,
    ...authCases,
    ...negativeCases,
  ]

  return {
    crudCases,
    searchFilterCases,
    sortingCases,
    authCases,
    negativeCases,
    allCases,
  }
}
