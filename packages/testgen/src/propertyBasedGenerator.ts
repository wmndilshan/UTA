/**
 * Property-Based Testing and Failure Shrinking Engine for UTA.
 * Generates partition boundaries (minimum, maximum, negative, empty, oversized,
 * special characters, inverted dates) and shrinks failing inputs to minimal reproducers.
 */

export interface PropertyBoundarySet {
  fieldName: string
  type: "number" | "text" | "email" | "date"
  validExamples: (string | number)[]
  boundaryValues: {
    empty?: string
    whitespace?: string
    negative?: number
    zero?: number
    maximum?: number
    oversizedText?: string
    specialChars?: string
    invertedDate?: { start: string; end: string }
  }
}

/**
 * Generates deterministic property-based boundary values for a given field and type.
 */
export function generatePropertyBoundaries(fieldName: string, type = "text"): PropertyBoundarySet {
  const normType = type.toLowerCase()
  const normField = fieldName.toLowerCase()

  if (normType === "number" || /price|cost|amount|quantity|qty|revenue|fee|total/i.test(normField)) {
    return {
      fieldName,
      type: "number",
      validExamples: [10, 25.5, 99.99],
      boundaryValues: {
        zero: 0,
        negative: -15.5,
        maximum: 9999999,
        empty: "",
      },
    }
  }

  if (normType === "date" || /date|departure|return|start|end|deadline/i.test(normField)) {
    return {
      fieldName,
      type: "date",
      validExamples: ["2026-12-01", "2026-12-15"],
      boundaryValues: {
        empty: "",
        invertedDate: {
          start: "2026-12-20",
          end: "2026-12-10", // Return before departure!
        },
      },
    }
  }

  if (normType === "email" || /email|mail/i.test(normField)) {
    return {
      fieldName,
      type: "email",
      validExamples: ["tester@example.com", "qa.user@company.internal"],
      boundaryValues: {
        empty: "",
        whitespace: "   ",
        specialChars: "tester@@example..com",
        oversizedText: "a".repeat(300) + "@example.com",
      },
    }
  }

  // Default text input
  return {
    fieldName,
    type: "text",
    validExamples: ["Valid Sample Text", "Alpha Widget Pro"],
    boundaryValues: {
      empty: "",
      whitespace: "     ",
      oversizedText: "X".repeat(2048),
      specialChars: "<script>alert('xss')</script>' OR '1'='1' 🌟🚀",
    },
  }
}

/**
 * Shrinks a failing input to its minimal reproducible form.
 * For strings: shrinks length by binary search or truncation while predicate holds.
 * For numbers: decreases magnitude towards 0 or boundary.
 */
export function shrinkFailingInput(
  failingValue: any,
  isFailingPredicate: (val: any) => boolean
): any {
  if (!isFailingPredicate(failingValue)) {
    return failingValue
  }

  // String shrinking: try progressively smaller prefixes/halves
  if (typeof failingValue === "string") {
    let current = failingValue
    const specialTokens = ["<script>", "' OR '1'='1", "🌟", " ", ""]

    // Try discrete minimal tokens first
    for (const tok of specialTokens) {
      if (current.includes(tok) && isFailingPredicate(tok)) {
        return tok
      }
    }

    // Binary search for shortest failing substring
    let low = 1
    let high = current.length
    let minimal = current

    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const candidate = current.slice(0, mid)
      if (isFailingPredicate(candidate)) {
        minimal = candidate
        high = mid - 1 // Try even shorter
      } else {
        low = mid + 1
      }
    }
    return minimal
  }

  // Number shrinking: try closest boundary to zero
  if (typeof failingValue === "number") {
    if (failingValue < 0) {
      // Negative number shrinking towards -1
      for (const candidate of [-1, -0.01, -0.001]) {
        if (isFailingPredicate(candidate)) return candidate
      }
    } else {
      // Large number shrinking towards 0
      for (const candidate of [0, 1, 10]) {
        if (isFailingPredicate(candidate)) return candidate
      }
    }
  }

  return failingValue
}

