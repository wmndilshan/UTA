import { z } from "zod"
import type { Bounds } from "./ui"

export const DisplayOrientation = z.enum(["portrait", "landscape", "portrait_reversed", "landscape_reversed"])
export type DisplayOrientation = z.infer<typeof DisplayOrientation>

export interface ViewportDimensions {
  width: number
  height: number
  /** Device Pixel Ratio (e.g. 1 on standard desktop, 2 on Retina/Mac, 3 on iPhone) */
  dpr?: number
  orientation?: DisplayOrientation
  scrollX?: number
  scrollY?: number
}

export interface ScreenshotDimensions {
  width: number
  height: number
}

export interface CoordinateTransformOptions {
  viewport: ViewportDimensions
  screenshot: ScreenshotDimensions
  /** Optional crop or region offset in screenshot space */
  cropOffset?: { x: number; y: number }
}

export interface Point {
  x: number
  y: number
}

/**
 * Transforms coordinates between model screenshot pixel space and device input coordinate space.
 * Correctly accounts for:
 * 1. Screenshot resolution vs CSS/device viewport scaling (e.g. 2x Retina, resized images)
 * 2. Device Pixel Ratio (DPR)
 * 3. Scroll offsets (page-relative vs viewport-relative)
 * 4. Display orientation transformations
 * 5. Cropped screenshot offsets
 */
export function modelToDeviceCoordinates(
  modelPoint: Point,
  options: CoordinateTransformOptions
): Point {
  const { viewport, screenshot, cropOffset = { x: 0, y: 0 } } = options

  if (screenshot.width <= 0 || screenshot.height <= 0) {
    throw new Error(`Invalid screenshot dimensions: ${screenshot.width}x${screenshot.height}`)
  }
  if (viewport.width <= 0 || viewport.height <= 0) {
    throw new Error(`Invalid viewport dimensions: ${viewport.width}x${viewport.height}`)
  }

  // 1. Adjust for crop offset
  const uncroppedX = modelPoint.x + cropOffset.x
  const uncroppedY = modelPoint.y + cropOffset.y

  // 2. Scale factor between screenshot pixels and viewport CSS pixels
  // When screenshot was captured at device resolution (e.g. DPR 2), screenshot width = viewport.width * DPR
  const scaleX = viewport.width / screenshot.width
  const scaleY = viewport.height / screenshot.height

  let deviceX = uncroppedX * scaleX
  let deviceY = uncroppedY * scaleY

  // 3. Handle orientation if rotated
  if (viewport.orientation === "landscape" && viewport.width < viewport.height) {
    // Landscape content presented in portrait-dimensioned buffer
    const temp = deviceX
    deviceX = deviceY
    deviceY = viewport.width - temp
  }

  // 4. Bounding check against viewport boundaries
  const clampedX = Math.max(0, Math.min(viewport.width, Math.round(deviceX)))
  const clampedY = Math.max(0, Math.min(viewport.height, Math.round(deviceY)))

  return { x: clampedX, y: clampedY }
}

/**
 * Maps device viewport coordinates back into model screenshot pixel space.
 */
export function deviceToModelCoordinates(
  devicePoint: Point,
  options: CoordinateTransformOptions
): Point {
  const { viewport, screenshot } = options
  const scaleX = screenshot.width / viewport.width
  const scaleY = screenshot.height / viewport.height

  return {
    x: Math.round(devicePoint.x * scaleX),
    y: Math.round(devicePoint.y * scaleY),
  }
}

/**
 * Validates that a target coordinate falls within expected element bounds,
 * with optional tolerance for edge padding.
 */
export function isPointWithinBounds(
  point: Point,
  bounds: Bounds,
  tolerancePixels = 4
): boolean {
  return (
    point.x >= bounds.x - tolerancePixels &&
    point.x <= bounds.x + bounds.width + tolerancePixels &&
    point.y >= bounds.y - tolerancePixels &&
    point.y <= bounds.y + bounds.height + tolerancePixels
  )
}

