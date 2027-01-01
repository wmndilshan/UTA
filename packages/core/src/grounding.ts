import { deflateSync } from "node:zlib"
import { decodePngRgba, type RgbaImage } from "./visualDiff"
import { flatten, isInteractive, type Bounds, type UiNode } from "./ui"

/** One numbered box of a set-of-marks screenshot. */
export interface GroundingMark {
  mark: number
  elementId: string
  bounds: Bounds
}

const COLORS = [[255, 59, 59], [230, 120, 0], [20, 150, 60], [40, 110, 240], [165, 70, 225], [225, 30, 90], [0, 140, 165], [150, 105, 0]] as const

/** 3×5 digits, one row per entry, most significant bit on the left. */
const DIGITS = ["75557", "26227", "71747", "71717", "55711", "74717", "74757", "71111", "75757", "75717"]

/**
 * Interactive elements worth a number: enabled, on screen, and not a wrapper that repeats
 * another element's exact box. The mark order is the tree order, so it is stable per snapshot.
 */
export function groundingMarks(root: UiNode, screen: { width: number; height: number }, limit = 120): GroundingMark[] {
  const seen = new Set<string>()
  const marks: GroundingMark[] = []
  for (const node of flatten(root)) {
    const box = node.bounds
    if (!box || !isInteractive(node) || !node.enabled || box.width < 4 || box.height < 4) continue
    const x = Math.max(0, box.x)
    const y = Math.max(0, box.y)
    const width = Math.min(screen.width, box.x + box.width) - x
    const height = Math.min(screen.height, box.y + box.height) - y
    if (width < 4 || height < 4) continue
    const key = `${x},${y},${width},${height}`
    if (seen.has(key)) continue
    seen.add(key)
    marks.push({ mark: marks.length + 1, elementId: node.id, bounds: { x, y, width, height } })
    if (marks.length >= limit) break
  }
  return marks
}

/** Draws numbered boxes on a PNG. Bounds are in the image's own pixels. */
export function drawGroundingMarks(png: Buffer, marks: GroundingMark[]): Buffer {
  const image = decodePngRgba(png)
  const scale = Math.max(2, Math.round(image.width / 240))
  const line = Math.max(2, Math.round(scale * 0.8))
  const fill = (x0: number, y0: number, width: number, height: number, color: readonly number[]) => {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(image.height, Math.round(y0 + height)); y++) {
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(image.width, Math.round(x0 + width)); x++) {
        image.data.set([color[0]!, color[1]!, color[2]!, 255], (y * image.width + x) * 4)
      }
    }
  }
  for (const { mark, bounds: { x, y, width, height } } of marks) {
    const color = COLORS[mark % COLORS.length]!
    fill(x, y, width, line, color)
    fill(x, y + height - line, width, line, color)
    fill(x, y, line, height, color)
    fill(x + width - line, y, line, height, color)
  }
  // Labels go last so a neighbour's border never crosses a number.
  for (const { mark, bounds: { x, y } } of marks) {
    const digits = String(mark)
    fill(x, y, (digits.length * 4 + 1) * scale, 7 * scale, COLORS[mark % COLORS.length]!)
    ;[...digits].forEach((digit, index) => {
      ;[...DIGITS[Number(digit)]!].forEach((bits, row) => {
        for (let column = 0; column < 3; column++) {
          if (Number(bits) & (4 >> column)) fill(x + (index * 4 + 1 + column) * scale, y + (row + 1) * scale, scale, scale, [255, 255, 255])
        }
      })
    })
  }
  return encodePngRgba(image)
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  let crc = 0xffffffff
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([length, body, tail])
}

/** Encodes opaque RGB (alpha is dropped): screenshots have none, and it keeps the file small. */
export function encodePngRgba(image: RgbaImage): Buffer {
  const { width, height, data } = image
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 2 // "Up" filter: flat UI areas become zeros
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const at = (y * width + x) * 4 + c
        raw[y * stride + 1 + x * 3 + c] = data[at]! - (y > 0 ? data[at - width * 4]! : 0)
      }
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}
