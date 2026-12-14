import { inflateSync } from "node:zlib"
import type { Bounds } from "./ui"

export interface RgbaImage {
  width: number
  height: number
  data: Uint8Array // RGBA pixels, length = width * height * 4
}

export interface VisualDiffOptions {
  maxDiffPercent?: number
  colorThreshold?: number // 0-255 per channel (default 15)
  maskBounds?: Bounds[]
}

export interface VisualDiffResult {
  passed: boolean
  diffPercent: number
  changedPixels: number
  totalUnmaskedPixels: number
  changedRegions: Bounds[]
  diffImage?: RgbaImage
}

/**
 * Parses raw RGBA pixels from a standard PNG buffer using node:zlib.
 */
export function decodePngRgba(buffer: Buffer): RgbaImage {
  // Check PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length < 8 ||
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47 ||
    buffer[4] !== 0x0d ||
    buffer[5] !== 0x0a ||
    buffer[6] !== 0x1a ||
    buffer[7] !== 0x0a
  ) {
    throw new Error("Invalid PNG signature")
  }

  let offset = 8
  let width = 0
  let height = 0
  let colorType = 6 // default RGBA
  const idatChunks: Buffer[] = []

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString("ascii", offset + 4, offset + 8)
    const dataOffset = offset + 8

    if (type === "IHDR") {
      width = buffer.readUInt32BE(dataOffset)
      height = buffer.readUInt32BE(dataOffset + 4)
      colorType = buffer[dataOffset + 9]!
    } else if (type === "IDAT") {
      idatChunks.push(buffer.subarray(dataOffset, dataOffset + length))
    } else if (type === "IEND") {
      break
    }

    offset += 8 + length + 4 // len + type + data + crc
  }

  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`)
  }

  const compressed = Buffer.concat(idatChunks)
  const decompressed = inflateSync(compressed)
  const bytesPerPixel = colorType === 6 ? 4 : colorType === 2 ? 3 : 1
  const stride = width * bytesPerPixel
  const rawRgba = new Uint8Array(width * height * 4)

  // Reconstruct filtered scanlines
  let srcOffset = 0
  const prevRow = new Uint8Array(stride)
  const currRow = new Uint8Array(stride)

  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    if (pb <= pc) return b
    return c
  }

  for (let y = 0; y < height; y++) {
    const filter = decompressed[srcOffset++]!
    for (let x = 0; x < stride; x++) {
      const byte = decompressed[srcOffset++]!
      const left = x >= bytesPerPixel ? currRow[x - bytesPerPixel]! : 0
      const up = prevRow[x]!
      const upLeft = x >= bytesPerPixel ? prevRow[x - bytesPerPixel]! : 0

      let val = 0
      switch (filter) {
        case 0: // None
          val = byte
          break
        case 1: // Sub
          val = (byte + left) & 0xff
          break
        case 2: // Up
          val = (byte + up) & 0xff
          break
        case 3: // Average
          val = (byte + Math.floor((left + up) / 2)) & 0xff
          break
        case 4: // Paeth
          val = (byte + paeth(left, up, upLeft)) & 0xff
          break
        default:
          val = byte
      }
      currRow[x] = val
    }

    // Convert currRow to standard RGBA in rawRgba
    const destRowOffset = y * width * 4
    for (let px = 0; px < width; px++) {
      const destIndex = destRowOffset + px * 4
      if (colorType === 6) {
        // RGBA
        const srcIndex = px * 4
        rawRgba[destIndex] = currRow[srcIndex]!
        rawRgba[destIndex + 1] = currRow[srcIndex + 1]!
        rawRgba[destIndex + 2] = currRow[srcIndex + 2]!
        rawRgba[destIndex + 3] = currRow[srcIndex + 3]!
      } else if (colorType === 2) {
        // RGB
        const srcIndex = px * 3
        rawRgba[destIndex] = currRow[srcIndex]!
        rawRgba[destIndex + 1] = currRow[srcIndex + 1]!
        rawRgba[destIndex + 2] = currRow[srcIndex + 2]!
        rawRgba[destIndex + 3] = 255
      } else {
        // Grayscale
        const val = currRow[px]!
        rawRgba[destIndex] = val
        rawRgba[destIndex + 1] = val
        rawRgba[destIndex + 2] = val
        rawRgba[destIndex + 3] = 255
      }
    }

    prevRow.set(currRow)
  }

  return { width, height, data: rawRgba }
}

/**
 * Compares two RGBA images, ignoring masked dynamic regions.
 */
export function compareRgbaImages(
  expected: RgbaImage,
  actual: RgbaImage,
  options: VisualDiffOptions = {},
): VisualDiffResult {
  const { maxDiffPercent = 0.5, colorThreshold = 15, maskBounds = [] } = options

  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      passed: false,
      diffPercent: 100,
      changedPixels: actual.width * actual.height,
      totalUnmaskedPixels: actual.width * actual.height,
      changedRegions: [{ x: 0, y: 0, width: Math.max(expected.width, actual.width), height: Math.max(expected.height, actual.height) }],
    }
  }

  const { width, height } = expected
  let changedPixels = 0
  let totalUnmasked = 0
  const diffData = new Uint8Array(width * height * 4)

  const isMasked = (x: number, y: number): boolean => {
    return maskBounds.some(
      b => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height,
    )
  }

  let minX = width
  let minY = height
  let maxX = 0
  let maxY = 0

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      if (isMasked(x, y)) {
        // Masked pixel: render dimmed gray in diff
        diffData[idx] = 128
        diffData[idx + 1] = 128
        diffData[idx + 2] = 128
        diffData[idx + 3] = 100
        continue
      }

      totalUnmasked++
      const dr = Math.abs(expected.data[idx]! - actual.data[idx]!)
      const dg = Math.abs(expected.data[idx + 1]! - actual.data[idx + 1]!)
      const db = Math.abs(expected.data[idx + 2]! - actual.data[idx + 2]!)
      const da = Math.abs(expected.data[idx + 3]! - actual.data[idx + 3]!)

      const diff = (dr + dg + db + da) / 4

      if (diff > colorThreshold) {
        changedPixels++
        // Highlight in prominent red
        diffData[idx] = 255
        diffData[idx + 1] = 0
        diffData[idx + 2] = 0
        diffData[idx + 3] = 255

        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      } else {
        // Subtle dimmed original
        diffData[idx] = actual.data[idx]!
        diffData[idx + 1] = actual.data[idx + 1]!
        diffData[idx + 2] = actual.data[idx + 2]!
        diffData[idx + 3] = 150
      }
    }
  }

  const diffPercent = totalUnmasked > 0 ? (changedPixels / totalUnmasked) * 100 : 0
  const passed = diffPercent <= maxDiffPercent

  const changedRegions: Bounds[] = []
  if (changedPixels > 0 && maxX >= minX && maxY >= minY) {
    changedRegions.push({
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    })
  }

  return {
    passed,
    diffPercent: Number(diffPercent.toFixed(2)),
    changedPixels,
    totalUnmaskedPixels: totalUnmasked,
    changedRegions,
    diffImage: { width, height, data: diffData },
  }
}

/**
 * End-to-end visual comparison of two PNG buffers.
 */
export function comparePngBuffers(
  expectedPng: Buffer,
  actualPng: Buffer,
  options: VisualDiffOptions = {},
): VisualDiffResult {
  const expected = decodePngRgba(expectedPng)
  const actual = decodePngRgba(actualPng)
  return compareRgbaImages(expected, actual, options)
}

