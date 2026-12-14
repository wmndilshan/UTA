import { describe, expect, it } from "vitest"
import {
  deviceToModelCoordinates,
  isPointWithinBounds,
  modelToDeviceCoordinates,
  type CoordinateTransformOptions,
} from "../src"

describe("Coordinate Transformation Subsystem (Vision Grounding)", () => {
  it("translates coordinates 1:1 on standard scale", () => {
    const options: CoordinateTransformOptions = {
      viewport: { width: 1280, height: 800, dpr: 1 },
      screenshot: { width: 1280, height: 800 },
    }

    const device = modelToDeviceCoordinates({ x: 640, y: 400 }, options)
    expect(device).toEqual({ x: 640, y: 400 })

    const model = deviceToModelCoordinates({ x: 640, y: 400 }, options)
    expect(model).toEqual({ x: 640, y: 400 })
  })

  it("handles High-DPI 2x Retina screenshots (Retina Mac / 2x Displays)", () => {
    // Viewport is 1440x900 CSS pixels, screenshot is 2880x1800 physical pixels
    const options: CoordinateTransformOptions = {
      viewport: { width: 1440, height: 900, dpr: 2 },
      screenshot: { width: 2880, height: 1800 },
    }

    // Model detects button at (1000, 500) in screenshot
    const device = modelToDeviceCoordinates({ x: 1000, y: 500 }, options)
    expect(device).toEqual({ x: 500, y: 250 })

    // Round-trip
    const model = deviceToModelCoordinates(device, options)
    expect(model).toEqual({ x: 1000, y: 500 })
  })

  it("handles mobile 3x High-DPI screens (iPhone Super Retina)", () => {
    // iPhone 14 Pro: 393 x 852 points, screenshot is 1179 x 2556 pixels
    const options: CoordinateTransformOptions = {
      viewport: { width: 393, height: 852, dpr: 3 },
      screenshot: { width: 1179, height: 2556 },
    }

    const device = modelToDeviceCoordinates({ x: 589.5, y: 1278 }, options)
    expect(device).toEqual({ x: 197, y: 426 })
  })

  it("handles downscaled / compressed screenshots sent to vision LLM", () => {
    // Viewport is 1920x1080, but screenshot was downscaled to 960x540 to save tokens
    const options: CoordinateTransformOptions = {
      viewport: { width: 1920, height: 1080 },
      screenshot: { width: 960, height: 540 },
    }

    const device = modelToDeviceCoordinates({ x: 480, y: 270 }, options)
    expect(device).toEqual({ x: 960, y: 540 })
  })

  it("handles cropped region offsets", () => {
    const options: CoordinateTransformOptions = {
      viewport: { width: 1000, height: 1000 },
      screenshot: { width: 500, height: 500 },
      cropOffset: { x: 250, y: 250 },
    }

    // Model coordinates (50, 50) within cropped image offset by (250, 250)
    // Uncropped = (300, 300) in 500x500 space -> scale 2x -> (600, 600)
    const device = modelToDeviceCoordinates({ x: 50, y: 50 }, options)
    expect(device).toEqual({ x: 600, y: 600 })
  })

  it("clamps out-of-bounds coordinates cleanly", () => {
    const options: CoordinateTransformOptions = {
      viewport: { width: 800, height: 600 },
      screenshot: { width: 800, height: 600 },
    }

    const clampedMax = modelToDeviceCoordinates({ x: 950, y: 700 }, options)
    expect(clampedMax).toEqual({ x: 800, y: 600 })

    const clampedMin = modelToDeviceCoordinates({ x: -50, y: -20 }, options)
    expect(clampedMin).toEqual({ x: 0, y: 0 })
  })

  it("verifies point containment inside bounding box with tolerance", () => {
    const bounds = { x: 100, y: 200, width: 80, height: 40 }

    // Center point
    expect(isPointWithinBounds({ x: 140, y: 220 }, bounds)).toBe(true)

    // Corner within 4px tolerance
    expect(isPointWithinBounds({ x: 98, y: 198 }, bounds, 4)).toBe(true)

    // Far outside point
    expect(isPointWithinBounds({ x: 300, y: 500 }, bounds)).toBe(false)
  })
})

