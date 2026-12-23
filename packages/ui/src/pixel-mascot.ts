import type { SKRSContext2D } from "@napi-rs/canvas"
import type { OptimizedBuffer, RGBA } from "@opentui/core"
import { color } from "./theme"

export const mascotFps = 16
export const mascotFrames = 6 * mascotFps
export const mascotWidth = 24
export const mascotHeight = 18

export type MascotFrame = { sprite: string; travel: number }
export type Stamp = (x: number, y: number, art: readonly string[], slope?: number) => void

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
  k: "#201b20", n: "#482f35", u: "#623d32", a: "#b37d57", d: "#d78645",
  g: "#ffca7e", h: "#ffdda1", i: "#ffe9bf", t: "#e7ceb4", e: "#d49980",
  y: "#ffc653", l: "#3eaea2", j: "#89dcdf", q: "#8974cb", x: "#ff9e96",
  z: "#6d8cab", S: "#f8fcff", D: "#c9dcec", C: "#ff8b2e",
  R: "#e23b4c", T: "#ad2236", G: "#35a566", F: "#227a49",
}

/** Coordinates are relative to the feet. Tilt layers together before mirroring
 * the pose. A space keeps the previous layer and a dot erases a pixel. */
export function spriteGrid({
  x = mascotWidth / 2 - 1, y = mascotHeight - 1, flip = false, width = mascotWidth, height = mascotHeight,
}: { x?: number; y?: number; flip?: boolean; width?: number; height?: number } = {}) {
  const pixels = Array<string>(width * height).fill(" ")
  const stamp: Stamp = (dx, dy, art, slope = 0) => {
    const left = Math.round(dx)
    const top = y + Math.round(dy)
    for (let row = 0; row < art.length; row++) {
      const line = art[row]!
      for (let col = 0; col < line.length; col++) {
        const ink = line[col]!
        if (ink === " ") continue
        const u = left + col
        const px = x + (flip ? -u : u)
        const py = top + row + Math.round(slope * u / 5)
        if (px >= 0 && px < width && py >= 0 && py < height) pixels[py * width + px] = ink === "." ? " " : ink
      }
    }
  }
  return { stamp, pixels }
}

/** Sample a half turn once per face. The paws can keep moving while the head rolls. */
export function headTurns(pixels: string[], width: number, height: number, radius: number) {
  return Array.from({ length: 16 }, (_, frame) => {
    const angle = (frame + 1) * Math.PI / 16
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const rows: string[] = []
    for (let y = -radius; y <= radius; y++) {
      let row = ""
      for (let x = -radius; x <= radius; x++) {
        const u = Math.round((width - 1) / 2 + x * cos - y * sin)
        const v = Math.round((height - 1) / 2 + x * sin + y * cos)
        row += u < 0 || u >= width ? " " : pixels[v * width + u] ?? " "
      }
      rows.push(row)
    }
    return rows
  })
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

/** Use the same seated sprite for the welcome mark and small reply badges. */
export function mascotIcon(sprite: string) {
  return (ctx: SKRSContext2D, width: number, height: number) => {
    const dot = Math.floor(Math.min(width / mascotWidth, height / mascotHeight))
    const left = Math.floor((width - mascotWidth * dot) / 2)
    const top = Math.floor((height - mascotHeight * dot) / 2)
    paintSprite(ctx, sprite, mascotWidth, dot, left, top)
  }
}

export function drawPixelMascot(
  buf: OptimizedBuffer, left: number, top: number, bg: RGBA, sprite: string, stride: number,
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
