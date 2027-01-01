import { describe, expect, it } from "vitest"
import { decodePngRgba, drawGroundingMarks, encodePngRgba, groundingMarks, type UiNode } from "../src/index"

const node = (id: string, extra: Partial<UiNode> = {}): UiNode => ({ id, role: "button", enabled: true, children: [], ...extra })
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

describe("visual grounding", () => {
  it("numbers only what can be used on screen, clipped to it, once per box", () => {
    const root = node("root", {
      role: "document",
      children: [
        node("a", { bounds: box(10, 10, 50, 30) }),
        node("same-box", { bounds: box(10, 10, 50, 30) }),
        node("disabled", { bounds: box(0, 50, 50, 30), enabled: false }),
        node("text", { role: "text", bounds: box(0, 90, 50, 30) }),
        node("below", { bounds: box(0, 500, 50, 30) }),
        node("edge", { bounds: box(180, 60, 50, 30) }),
      ],
    })
    expect(groundingMarks(root, { width: 200, height: 200 })).toEqual([
      { mark: 1, elementId: "a", bounds: box(10, 10, 50, 30) },
      { mark: 2, elementId: "edge", bounds: box(180, 60, 20, 30) },
    ])
  })

  it("draws the box and its number without touching the rest of the image", () => {
    const blank = { width: 200, height: 100, data: new Uint8Array(200 * 100 * 4).fill(255) }
    const png = encodePngRgba(blank)
    expect(Buffer.from(decodePngRgba(png).data).equals(Buffer.from(blank.data))).toBe(true)
    const marked = decodePngRgba(drawGroundingMarks(png, [{ mark: 1, elementId: "a", bounds: box(20, 20, 100, 50) }]))
    const pixel = (x: number, y: number) => [...marked.data.slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 3)]
    expect(pixel(119, 45)).toEqual([230, 120, 0]) // right border
    expect(pixel(70, 50)).toEqual([255, 255, 255]) // inside stays visible
    expect(pixel(5, 5)).toEqual([255, 255, 255]) // outside untouched
  })
})
