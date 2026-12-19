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
  k: "#201b20", n: "#614a43", u: "#80604e", a: "#b37d57", d: "#d5a477",
  g: "#edc593", h: "#f7dcb5", i: "#ffebd0", t: "#e7ceb4", e: "#d49980",
  y: "#ffc653", l: "#3eaea2", j: "#89dcdf", q: "#8974cb", x: "#ffb1a6",
}

/** The origin is between the feet. Flip and rotate the entire pose, and
 * tilt the head layers about their shared center. A space leaves the previous
 * layer untouched, a dot removes a pixel (for example a folded ear tip). */
export function spriteGrid({
  x, y, flip = false, turns = 0, headX = 0, width = mascotWidth, height = mascotRows * 2,
}: {
  x: number; y: number; flip?: boolean; turns?: number; headX?: number; width?: number; height?: number
}) {
  const pivot = 6
  const pixels = Array<string>(width * height).fill(" ")
  function stamp(dx: number, dy: number, art: readonly string[], slope = 0) {
    for (let row = 0; row < art.length; row++) {
      const line = art[row]!
      for (let col = 0; col < line.length; col++) {
        const ink = line[col]!
        if (ink === " ") continue
        let u = flip ? -dx - col : dx + col
        let v = dy + row + pivot
        if (slope) v += Math.round(slope * (u - headX) / 5)
        for (let i = 0; i < turns; i++) [u, v] = [-v, u]
        const px = x + u
        const py = y + v - pivot
        if (px >= 0 && px < width && py >= 0 && py < height) pixels[py * width + px] = ink === "." ? " " : ink
      }
    }
  }
  return { stamp, pixels }
}

export function paintPixelMascot(ctx: SKRSContext2D, width: number, height: number, sprite: string): void {
  const scale = Math.floor(Math.min(width / mascotWidth, height / (2 * mascotRows)))
  const left = Math.floor((width - mascotWidth * scale) / 2)
  const top = Math.floor(height / 2) - mascotRows * scale
  paintSprite(ctx, sprite, mascotWidth, scale, left, top)
}

export function paintSprite(
  ctx: SKRSContext2D, sprite: string, stride: number, dot: number, left: number, top: number,
): void {
  for (let i = 0; i < sprite.length; i++) {
    const key = sprite[i]!
    const ink = mascotPalette[key]
    if (!ink) continue
    const col = i % stride
    let run = 1
    while (col + run < stride && sprite[i + run] === key) run++
    ctx.fillStyle = ink
    ctx.fillRect(left + col * dot, top + Math.floor(i / stride) * dot, run * dot, dot)
    i += run - 1
  }
}

export function drawPixelMascot(
  buf: OptimizedBuffer, left: number, top: number, bg: RGBA, sprite: string, stride = mascotWidth,
): void {
  for (let row = 0; row * 2 * stride < sprite.length; row++) {
    for (let col = 0; col < stride; col++) {
      const i = row * stride * 2 + col
      const upper = mascotPalette[sprite[i]!]
      const lower = mascotPalette[sprite[i + stride]!]
      if (upper || lower) buf.setCell(left + col, top + row, "▀", upper ? color(upper) : bg, lower ? color(lower) : bg)
    }
  }
}
