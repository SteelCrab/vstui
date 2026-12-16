// The activity bar's icons as images: codicons (assets/icons, CC BY 4.0),
// drawn by terminals with Kitty graphics or Sixel.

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

/** A white icon recolored: every pixel takes `hex` (`#rrggbb`) and keeps
 * its alpha. Rows come out packed, `width * 4` bytes each. */
export function tint(pixels: Pixels, hex: string): Uint8Array {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const out = new Uint8Array(pixels.width * pixels.height * 4)
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) {
      const to = (y * pixels.width + x) * 4
      out[to] = r!
      out[to + 1] = g!
      out[to + 2] = b!
      out[to + 3] = pixels.data[y * pixels.stride + x * 4 + 3]!
    }
  }
  return out
}

/** An icon in the activity bar's two colors. */
export interface IconImages {
  /** A view that does not show. */
  dim: NativeImage
  /** The view that shows. */
  bright: NativeImage
}

/** Each item's icon from `assets/icons/<item>.png`; null when one cannot
 * be read, and the activity bar draws glyphs instead. */
export function loadIconImages(items: readonly string[], dim: string, bright: string): Record<string, IconImages> | null {
  const loaded: Record<string, IconImages> = {}
  try {
    for (const item of items) {
      const white = NativeImage.decode(readFileSync(join(ICON_DIR, `${item}.png`)))
      const raw = white.raw("rgba8")
      const color = (hex: string) => NativeImage.fromRgba(tint(raw, hex), raw.width, raw.height)
      loaded[item] = { dim: color(dim), bright: color(bright) }
      white.dispose()
    }
  } catch {
    for (const images of Object.values(loaded)) {
      images.dim.dispose()
      images.bright.dispose()
    }
    return null
  }
  return loaded
}
