import { PNG } from "pngjs"

/**
 * Share of pixels that changed between two screenshots inside a window around a point
 * (0..1). Looking near the tap keeps unrelated animation (ad banners, clocks) from
 * counting as the tap's effect.
 */
export function changeNear(before: Buffer, after: Buffer, point: { x: number; y: number }, windowShare = 0.3): number {
  const a = PNG.sync.read(before)
  const b = PNG.sync.read(after)
  if (a.width !== b.width || a.height !== b.height) return 1
  const halfW = Math.round((a.width * windowShare) / 2)
  const halfH = Math.round((a.height * windowShare) / 2)
  const x0 = Math.max(0, point.x - halfW)
  const x1 = Math.min(a.width, point.x + halfW)
  const y0 = Math.max(0, point.y - halfH)
  const y1 = Math.min(a.height, point.y + halfH)
  let changed = 0
  let total = 0
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * a.width + x) * 4
      const delta = Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 1]! - b.data[i + 1]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!)
      if (delta > 48) changed++
      total++
    }
  }
  return total ? changed / total : 0
}
