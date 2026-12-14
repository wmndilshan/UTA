import { PNG } from "pngjs"
import { describe, expect, it } from "vitest"
import { changeNear } from "../src/visualChange"

function image(paint: (x: number, y: number) => [number, number, number]): Buffer {
  const png = new PNG({ width: 200, height: 400 })
  for (let y = 0; y < 400; y++) for (let x = 0; x < 200; x++) {
    const [r, g, b] = paint(x, y)
    const i = (y * 200 + x) * 4
    png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255
  }
  return PNG.sync.write(png)
}

const table = image(() => [20, 120, 20])
const cardPlayed = image((x, y) => (x > 60 && x < 120 && y > 300 && y < 380 ? [20, 120, 20] : y > 300 ? [250, 250, 250] : [20, 120, 20]))
const handBefore = image((x, y) => (y > 300 ? [250, 250, 250] : [20, 120, 20]))
const bannerOnly = image((x, y) => (y > 380 ? [10, 80, 220] : y > 300 ? [250, 250, 250] : [20, 120, 20]))

describe("changeNear", () => {
  it("sees a change where the tap happened", () => {
    expect(changeNear(handBefore, cardPlayed, { x: 90, y: 340 })).toBeGreaterThan(0.05)
  })

  it("ignores a change far from the tap (e.g. an animated ad banner)", () => {
    expect(changeNear(handBefore, bannerOnly, { x: 100, y: 100 })).toBeLessThan(0.01)
  })

  it("reports no change for identical screens", () => {
    expect(changeNear(table, table, { x: 100, y: 200 })).toBe(0)
  })
})
