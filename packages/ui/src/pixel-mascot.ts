import type { SKRSContext2D } from "@napi-rs/canvas"
import type { OptimizedBuffer, RGBA } from "@opentui/core"
import { color } from "./theme"

export const mascotFps = 8
export const mascotFrames = 32
export const mascotWidth = 20
export const mascotRows = 7

/** Shuffle once per window. Pick on first display so terminal tabs don't consume a turn. */
export function motionPicker<T extends string>(motions: readonly [T, ...T[]]) {
  const order = [...motions]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const pick = order[j]!
    order[j] = order[i]!
    order[i] = pick
  }
  const assigned = new WeakMap<object, T>()
  let next = 0
  return (chat: object) => {
    let motion = assigned.get(chat)
    if (motion === undefined) {
      motion = order[next]!
      next = (next + 1) % order.length
      assigned.set(chat, motion)
    }
    return motion
  }
}

export const mascotPalette: Record<string, string> = {
  "#": "#432739", o: "#ffa454", s: "#d96236", w: "#fff5dd", c: "#f5c796", p: "#ff8a87",
  f: "#ffe1a9", v: "#fffef1", m: "#ffb096", r: "#f55464", b: "#c48248",
}

/** The origin is between the feet. Flip and rotate the entire pose, and
 * tilt the head layers about their shared center. A space leaves the previous
 * layer untouched, a dot removes a pixel (for example a folded ear tip). */
export function spriteGrid({ x, y, flip = false, turns = 0, headX = 0 }: {
  x: number; y: number; flip?: boolean; turns?: number; headX?: number
}) {
  const pixels = Array<string>(mascotWidth * mascotRows * 2).fill(" ")
  function stamp(dx: number, dy: number, art: readonly string[], slope = 0) {
    for (let row = 0; row < art.length; row++) {
      const line = art[row]!
      for (let col = 0; col < line.length; col++) {
        const ink = line[col]!
        if (ink === " ") continue
        let u = flip ? -dx - col : dx + col
        let v = dy + row + 6
        if (slope) v += Math.round(slope * (u - headX) / 5)
        for (let i = 0; i < turns; i++) [u, v] = [-v, u]
        const px = x + u
        const py = y + v - 6
        if (px >= 0 && px < mascotWidth && py >= 0 && py < mascotRows * 2) pixels[py * mascotWidth + px] = ink === "." ? " " : ink
      }
    }
  }
  return { stamp, pixels }
}

export function paintPixelMascot(ctx: SKRSContext2D, width: number, height: number, sprite: string): void {
  const scale = Math.floor(Math.min(width / mascotWidth, height / (2 * mascotRows)))
  const left = Math.floor((width - mascotWidth * scale) / 2)
  const top = Math.floor(height / 2) - mascotRows * scale
  for (let i = 0; i < sprite.length; i++) {
    const ink = mascotPalette[sprite[i]!]
    if (!ink) continue
    ctx.fillStyle = ink
    ctx.fillRect(left + i % mascotWidth * scale, top + Math.floor(i / mascotWidth) * scale, scale, scale)
  }
}

export function drawPixelMascot(buf: OptimizedBuffer, left: number, top: number, bg: RGBA, sprite: string): void {
  for (let row = 0; row < mascotRows; row++) {
    for (let col = 0; col < mascotWidth; col++) {
      const i = row * mascotWidth * 2 + col
      const upper = mascotPalette[sprite[i]!]
      const lower = mascotPalette[sprite[i + mascotWidth]!]
      if (upper || lower) buf.setCell(left + col, top + row, "▀", upper ? color(upper) : bg, lower ? color(lower) : bg)
    }
  }
}
