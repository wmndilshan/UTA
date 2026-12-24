/**
 * Constraint-aware deterministic test data generator with repeatable seeds.
 * Provides realistic synthetic values for positive, negative, boundary, and security edge cases.
 */
export class TestDataGenerator {
  private currentSeed: number

  constructor(seed = 42) {
    this.currentSeed = seed
  }

  /** Simple deterministic pseudo-random generator (LCG) */
  private nextRandom(): number {
    this.currentSeed = (this.currentSeed * 1664525 + 1013904223) % 4294967296
    return this.currentSeed / 4294967296
  }

  email(kind: "valid" | "invalid_format" | "missing_at" | "missing_domain" | "special_chars" = "valid"): string {
    const id = Math.floor(this.nextRandom() * 1000)
    switch (kind) {
      case "valid": return `test.user.${id}@example.com`
      case "invalid_format": return `test.user.${id}.example.com`
      case "missing_at": return `testuser${id}example.com`
      case "missing_domain": return `test.user.${id}@`
      case "special_chars": return `test+user.${id}!#$%&'*+/=?^_\`{|}~-@example.org`
    }
  }

  password(kind: "valid_strong" | "too_short" | "missing_number" | "missing_special" | "empty" = "valid_strong"): string {
    switch (kind) {
      case "valid_strong": return "P@ssw0rd!2026Secure"
      case "too_short": return "P1!"
      case "missing_number": return "Password!Secure"
      case "missing_special": return "Password123456"
      case "empty": return ""
    }
  }

  number(kind: "valid_int" | "valid_float" | "zero" | "negative" | "boundary_max" | "overflow_string" = "valid_int"): string {
    const n = Math.floor(this.nextRandom() * 500) + 1
    switch (kind) {
      case "valid_int": return String(n)
      case "valid_float": return `${n}.99`
      case "zero": return "0"
      case "negative": return `-${n}`
      case "boundary_max": return "9007199254740991"
      case "overflow_string": return "99999999999999999999999999999999999999999"
    }
  }

  date(kind: "today" | "past" | "future" | "leap_year" | "invalid_date" = "today"): string {
    switch (kind) {
      case "today": return new Date().toISOString().split("T")[0]!
      case "past": return "1995-05-15"
      case "future": return "2035-12-31"
      case "leap_year": return "2024-02-29"
      case "invalid_date": return "2024-02-30"
    }
  }

  text(kind: "normal" | "empty" | "min_length" | "max_length" | "unicode_emoji" | "html_injection" | "sql_injection" = "normal"): string {
    const id = Math.floor(this.nextRandom() * 1000)
    switch (kind) {
      case "normal": return `Sample Item ${id}`
      case "empty": return ""
      case "min_length": return "A"
      case "max_length": return "X".repeat(500)
      case "unicode_emoji": return `Alpha Item ${id} 🚀 📱 🌟 测试`
      case "html_injection": return `<script>alert("xss-${id}")</script>`
      case "sql_injection": return `' OR '1'='1`
    }
  }

  phone(kind: "valid" | "invalid_length" | "letters" = "valid"): string {
    const id = Math.floor(this.nextRandom() * 9000000) + 1000000
    switch (kind) {
      case "valid": return `+1555${id}`
      case "invalid_length": return "12"
      case "letters": return "555-CALL-NOW"
    }
  }

  /**
   * Generates a suitable value for a given field description and desired category.
   */
  valueForField(fieldName: string, fieldType = "text", category: "valid" | "invalid" | "boundary" = "valid"): string {
    const lower = fieldName.toLowerCase()
    if (/email/i.test(lower) || fieldType === "email") {
      return this.email(category === "valid" ? "valid" : category === "invalid" ? "invalid_format" : "special_chars")
    }
    if (/password/i.test(lower) || fieldType === "password") {
      return this.password(category === "valid" ? "valid_strong" : category === "invalid" ? "too_short" : "empty")
    }
    if (/price|amount|quantity|count|age|num/i.test(lower) || fieldType === "number") {
      // A count of something is a whole number: a decimal is not a valid value for it.
      const isCount = /\b(qty|quantities|quantity|count|stock|age|units?|pieces?|items?|seats?|days?|nights?|guests?|rooms?|tickets?|copies|portions?|servings?)\b|how many|number of/i.test(lower)
      if (isCount && category === "valid") return this.number("valid_int")
      return this.number(category === "valid" ? "valid_float" : category === "invalid" ? "negative" : "boundary_max")
    }
    if (/date|birth|deadline/i.test(lower) || fieldType === "date") {
      return this.date(category === "valid" ? "today" : category === "invalid" ? "invalid_date" : "leap_year")
    }
    if (/phone|tel|mobile/i.test(lower) || fieldType === "tel") {
      return this.phone(category === "valid" ? "valid" : category === "invalid" ? "invalid_length" : "letters")
    }
    return this.text(category === "valid" ? "normal" : category === "invalid" ? "empty" : "unicode_emoji")
  }

  /**
   * Generates a confirmation password that either matches or conflicts with original.
   */
  confirmPassword(password: string, match = true): string {
    return match ? password : `${password}_mismatch_99`
  }

  /**
   * Generates a dependent date relative to a base date.
   */
  dateRange(baseDateStr: string, relation: "after" | "before" = "after", offsetDays = 3): string {
    const base = new Date(baseDateStr)
    if (isNaN(base.getTime())) return "2026-12-31"
    const target = new Date(base)
    target.setDate(base.getDate() + (relation === "after" ? offsetDays : -offsetDays))
    return target.toISOString().split("T")[0]!
  }

  /**
   * Generates dependent select options (category -> subcategory).
   */
  dependentCategory(category: string): { valid: string; invalid: string } {
    const catalog: Record<string, { valid: string; invalid: string }> = {
      electronics: { valid: "Laptops", invalid: "Fresh Apples" },
      clothing: { valid: "Jackets", invalid: "Microprocessors" },
      flights: { valid: "Business Class", invalid: "King Size Bed" },
      hotels: { valid: "Suite Room", invalid: "Flight Seat 12A" },
    }
    const hit = catalog[category.toLowerCase()]
    return hit ?? { valid: "Standard", invalid: "Unknown Subcategory" }
  }

  /**
   * Calculates consistent total from quantity and unit price.
   */
  priceQuantityTotal(unitPrice: number, quantity: number): { quantity: number; unitPrice: number; total: number; formattedTotal: string } {
    const total = parseFloat((unitPrice * quantity).toFixed(2))
    return {
      quantity,
      unitPrice,
      total,
      formattedTotal: `$${total.toFixed(2)}`,
    }
  }
}

export interface TrackedRecord {
  id: string
  type: string
  key: string
  values: Record<string, string>
  createdAt: string
  status: "created" | "updated" | "deleted"
  cleanable: boolean
}

/**
 * Tracks data created during autonomous testing sessions to manage dependencies and cleanup.
 */
export class DataLifecycleTracker {
  private readonly records: Map<string, TrackedRecord> = new Map()

  recordCreated(type: string, key: string, values: Record<string, string>, cleanable = true): TrackedRecord {
    const id = `rec_${type}_${Date.now()}_${Math.floor(Math.random() * 1000)}`
    const record: TrackedRecord = {
      id,
      type,
      key,
      values,
      createdAt: new Date().toISOString(),
      status: "created",
      cleanable,
    }
    this.records.set(id, record)
    return record
  }

  recordUpdated(id: string, updatedValues: Record<string, string>): TrackedRecord | undefined {
    const record = this.records.get(id)
    if (!record) return undefined
    record.values = { ...record.values, ...updatedValues }
    record.status = "updated"
    return record
  }

  recordDeleted(id: string): boolean {
    const record = this.records.get(id)
    if (!record) return false
    record.status = "deleted"
    return true
  }

  getRecords(type?: string): TrackedRecord[] {
    const list = Array.from(this.records.values())
    return type ? list.filter(r => r.type === type) : list
  }

  getPendingCleanup(): TrackedRecord[] {
    return Array.from(this.records.values()).filter(r => r.cleanable && r.status !== "deleted")
  }
}

