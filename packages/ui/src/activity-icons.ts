// The activity bar's icons as images: codicons (assets/icons, CC BY 4.0),
// drawn by terminals with Kitty graphics or Sixel.
//
// A terminal leaves the cells under an image at its own default background,
// so a transparent pixel would show that color, not the theme's. So each
// icon is baked onto the activity bar's background, every pixel opaque, on a
// canvas the shape of the cells the image covers.

import { NativeImage } from "@opentui/core"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ICON_DIR = join(import.meta.dir, "..", "assets", "icons")

/** Pixels in RGBA order, `stride` bytes per row. */
export interface Pixels {
  data: Uint8Array
  width: number
  height: number
  stride: number
}

/** An icon's shape: its alpha, one byte per pixel, row by row. The icons
 * are white, so the alpha is all they have. */
export interface Mask {
  alpha: Uint8Array
  width: number
  height: number
}

export function maskOf(pixels: Pixels): Mask {
  const alpha = new Uint8Array(pixels.width * pixels.height)
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) alpha[y * pixels.width + x] = pixels.data[y * pixels.stride + x * 4 + 3]!
  }
  return { alpha, width: pixels.width, height: pixels.height }
}

/** The smallest canvas of shape `aspect` (width over height) that holds an
 * icon: the icon keeps its size and fills the canvas's shorter side. */
export function canvasSize(icon: { width: number; height: number }, aspect: number): { width: number; height: number } {
  if (icon.width / icon.height <= aspect) return { width: Math.max(icon.width, Math.round(icon.height * aspect)), height: icon.height }
  return { width: icon.width, height: Math.max(icon.height, Math.round(icon.width / aspect)) }
}

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

/** The icon in `fg` (`#rrggbb`) over `bg`, centered on a `width` by
 * `height` canvas of `bg`. Every pixel is opaque. Rows are packed, `width * 4`
 * bytes each. */
export function bake(icon: Mask, fg: string, bg: string, width: number, height: number): Uint8Array {
  const front = rgb(fg)
  const back = rgb(bg)
  const left = Math.floor((width - icon.width) / 2)
  const top = Math.floor((height - icon.height) / 2)
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ix = x - left
      const iy = y - top
      const inside = ix >= 0 && ix < icon.width && iy >= 0 && iy < icon.height
      const a = inside ? icon.alpha[iy * icon.width + ix]! / 255 : 0
      const at = (y * width + x) * 4
      for (let c = 0; c < 3; c++) out[at + c] = Math.round(back[c]! + (front[c]! - back[c]!) * a)
      out[at + 3] = 255
    }
  }
  return out
}

/** The activity bar's colors the icons are baked in, as `#rrggbb`. */
export interface IconColors {
  /** A view that does not show. */
  dim: string
  /** The view that shows, or one under the mouse. */
  bright: string
  /** The activity bar's background. */
  background: string
}

/** An icon in the activity bar's two colors. */
export interface IconImages {
  dim: NativeImage
  bright: NativeImage
}

/** Each item's icon shape from `assets/icons/<item>.png`; null when one
 * cannot be read, and the activity bar draws glyphs instead. */
export function loadIconMasks(items: readonly string[]): Record<string, Mask> | null {
  const masks: Record<string, Mask> = {}
  for (const item of items) {
    let image: NativeImage
    try {
      image = NativeImage.decode(readFileSync(join(ICON_DIR, `${item}.png`)))
    } catch {
      return null
    }
    try {
      masks[item] = maskOf(image.raw("rgba8"))
    } finally {
      image.dispose()
    }
  }
  return masks
}

/** Every icon baked in both colors on the background, each on a canvas of
 * shape `aspect` (width over height in pixels). */
export function bakeIconImages(masks: Record<string, Mask>, colors: IconColors, aspect: number): Record<string, IconImages> {
  const images: Record<string, IconImages> = {}
  for (const [item, mask] of Object.entries(masks)) {
    const { width, height } = canvasSize(mask, aspect)
    const image = (fg: string) => NativeImage.fromRgba(bake(mask, fg, colors.background, width, height), width, height)
    images[item] = { dim: image(colors.dim), bright: image(colors.bright) }
  }
  return images
}
