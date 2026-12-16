// Small drawing helpers on top of OpenTUI's cell buffer.

import type { OptimizedBuffer, RGBA } from "@opentui/core"

/** Cells a string takes on screen (wide CJK chars take two). */
export function width(s: string): number {
  return Bun.stringWidth(s)
}

/** Cuts `s` to at most `max` cells, ending with an ellipsis when cut. */
export function fit(s: string, max: number): string {
  if (max <= 0) return ""
  if (width(s) <= max) return s
  let out = ""
  for (const ch of s) {
    if (width(out + ch) > max - 1) break
    out += ch
  }
  return out + "…"
}

export function fill(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, bg: RGBA): void {
  if (w > 0 && h > 0) buf.fillRect(x, y, w, h, bg)
}

/** Draws text cut to `max` cells. Returns the cells used. */
export function text(buf: OptimizedBuffer, x: number, y: number, s: string, max: number, fg: RGBA, bg: RGBA, bold = false): number {
  const cut = fit(s, max)
  if (cut) buf.drawText(cut, x, y, fg, bg, bold ? 1 : 0)
  return width(cut)
}
