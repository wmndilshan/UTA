import { deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import {
  comparePngBuffers,
  compareRgbaImages,
  decodePngRgba,
  type RgbaImage,
} from "../src/visualDiff"

/**
 * Helper to construct a valid in-memory PNG buffer with given width, height, and RGBA data.
 */
function createTestPng(width: number, height: number, fillRgba: [number, number, number, number]): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  // IHDR chunk
  const ihdrData = Buffer.alloc(13)
  ihdrData.writeUInt32BE(width, 0)
  ihdrData.writeUInt32BE(height, 4)
  ihdrData[8] = 8 // bit depth
  ihdrData[9] = 6 // color type RGBA
  ihdrData[10] = 0 // compression
  ihdrData[11] = 0 // filter
  ihdrData[12] = 0 // interlace

  const ihdrChunk = Buffer.alloc(12 + 13)
  ihdrChunk.writeUInt32BE(13, 0)
  ihdrChunk.write("IHDR", 4, "ascii")
  ihdrData.copy(ihdrChunk, 8)
  ihdrChunk.writeInt32BE(0, 21) // dummy crc

  // Raw scanlines: 1 filter byte (0 = none) + width * 4 bytes per row
  const rowLength = 1 + width * 4
  const rawScanlines = Buffer.alloc(rowLength * height)
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowLength
    rawScanlines[rowOffset] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const pxOffset = rowOffset + 1 + x * 4
      rawScanlines[pxOffset] = fillRgba[0]
      rawScanlines[pxOffset + 1] = fillRgba[1]
      rawScanlines[pxOffset + 2] = fillRgba[2]
      rawScanlines[pxOffset + 3] = fillRgba[3]
    }
  }

  const compressed = deflateSync(rawScanlines)
  const idatChunk = Buffer.alloc(12 + compressed.length)
  idatChunk.writeUInt32BE(compressed.length, 0)
  idatChunk.write("IDAT", 4, "ascii")
  compressed.copy(idatChunk, 8)
  idatChunk.writeInt32BE(0, 8 + compressed.length)

  // IEND chunk
  const iendChunk = Buffer.alloc(12)
  iendChunk.writeUInt32BE(0, 0)
  iendChunk.write("IEND", 4, "ascii")
  iendChunk.writeInt32BE(0, 8)

  return Buffer.concat([header, ihdrChunk, idatChunk, iendChunk])
}

describe("Milestone C: Visual Regression & Local Image Comparison", () => {
  it("decodes raw RGBA pixels from valid PNG buffer", () => {
    const png = createTestPng(20, 10, [10, 20, 30, 255])
    const decoded = decodePngRgba(png)

    expect(decoded.width).toBe(20)
    expect(decoded.height).toBe(10)
    expect(decoded.data.length).toBe(20 * 10 * 4)
    expect(decoded.data[0]).toBe(10) // R
    expect(decoded.data[1]).toBe(20) // G
    expect(decoded.data[2]).toBe(30) // B
    expect(decoded.data[3]).toBe(255) // A
  })

  it("verifies identical images produce 0% diff and pass", () => {
    const basePng = createTestPng(50, 50, [240, 240, 240, 255])
    const samePng = createTestPng(50, 50, [240, 240, 240, 255])

    const res = comparePngBuffers(basePng, samePng)
    expect(res.passed).toBe(true)
    expect(res.diffPercent).toBe(0)
    expect(res.changedPixels).toBe(0)
    expect(res.changedRegions.length).toBe(0)
  })

  it("detects visual mismatch when colors change", () => {
    const basePng = createTestPng(40, 40, [255, 255, 255, 255])
    const modifiedPng = createTestPng(40, 40, [0, 0, 0, 255])

    const res = comparePngBuffers(basePng, modifiedPng, { maxDiffPercent: 1.0 })
    expect(res.passed).toBe(false)
    expect(res.diffPercent).toBe(100)
    expect(res.changedPixels).toBe(1600)
    expect(res.changedRegions.length).toBe(1)
  })

  it("masks dynamic regions (timestamps, banners) during visual diff", () => {
    const width = 100
    const height = 100
    const img1: RgbaImage = { width, height, data: new Uint8Array(width * height * 4).fill(200) }
    const img2: RgbaImage = { width, height, data: new Uint8Array(width * height * 4).fill(200) }

    // Modify a 20x20 region at top-right (e.g. dynamic live timestamp clock)
    for (let y = 0; y < 20; y++) {
      for (let x = 80; x < 100; x++) {
        const idx = (y * width + x) * 4
        img2.data[idx] = 50 // R changed
        img2.data[idx + 1] = 50 // G changed
      }
    }

    // Without mask: should fail
    const unmasked = compareRgbaImages(img1, img2, { maxDiffPercent: 0.1 })
    expect(unmasked.passed).toBe(false)
    expect(unmasked.changedPixels).toBe(400) // 20 * 20

    // With mask covering timestamp [80, 0, 20, 20]: should pass!
    const masked = compareRgbaImages(img1, img2, {
      maxDiffPercent: 0.1,
      maskBounds: [{ x: 80, y: 0, width: 20, height: 20 }],
    })
    expect(masked.passed).toBe(true)
    expect(masked.changedPixels).toBe(0)
    expect(masked.diffPercent).toBe(0)
  })
})

