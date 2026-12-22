// The winter backdrop of a chat: falling snow and a snowy row of trees. It is
// made of terminal cells only, so --text and graphics terminals show the same.

import type { OptimizedBuffer } from "@opentui/core"
import { fill } from "./draw"
import { color } from "./theme"

export const snowFps = 10

export type Area = { x: number; y: number; width: number; height: number }
export type WinterOptions = { light: boolean; background: string; snow: boolean; landscape: boolean }

// One letter is half a cell, close to a square dot. R, Y and B are the bulbs.
const fir = [
  "     y     ",
  "    yyy    ",
  "     g     ",
  "    sgg    ",
  "   ssggg   ",
  "    gRg    ",
  "   sgggG   ",
  "  ssgggYG  ",
  "    ggG    ",
  "   sgggG   ",
  "  sgBgggG  ",
  " ssgggRggG ",
  "   gggGG   ",
  "  sgggggG  ",
  " sgRgggBgG ",
  "ssgggYggggG",
  "    ttt    ",
  "    ttt    ",
]
const pine = [
  "   s   ",
  "  sgg  ",
  "  ggG  ",
  " sgggG ",
  "  ggG  ",
  " sggGG ",
  "ssggggG",
  "   t   ",
  "   t   ",
]
const sapling = [
  "  s  ",
  " sgG ",
  " ggG ",
  "sgggG",
  "  t  ",
]
const snowman = [
  "  kkk  ",
  " kkkkk ",
  "  www  ",
  " wkwkw ",
  " wwoww ",
  " rrrrr ",
  " wwwrw ",
  "wwwwwww",
  "wwwkwww",
  "wwwwwww",
  " wwwww ",
]
const gifts = [
  "  y       ",
  " yyy   r  ",
  "rryrr rrr ",
  "rryrrggrgg",
  "yyyyyrrrrr",
  "rryrrggrgg",
  "rryrrggrgg",
]
export const winterArt = [fir, snowman, pine, gifts, fir, pine, sapling] as const

const inks: Record<"light" | "dark", Record<string, string>> = {
  dark: {
    g: "#2f9461", G: "#1d6b45", s: "#eaf4fb", t: "#8a6042", y: "#ffd166", r: "#e0454f",
    w: "#eef5fa", k: "#56647a", o: "#ff9f45", R: "#ff5d5d", Y: "#ffd166", B: "#6ec6ff", "*": "#fffbe6",
    "-": "#e3eef6", "=": "#b4c8d9",
  },
  light: {
    g: "#2f8a57", G: "#1f6b43", s: "#bdd6e4", t: "#7a5236", y: "#d99a17", r: "#c8323c",
    w: "#c9dde9", k: "#3d4a5c", o: "#d9731f", R: "#d92f3a", Y: "#e0a21b", B: "#2f7fc4", "*": "#fff0b3",
    "-": "#bdd6e4", "=": "#d6e6ef",
  },
}
const flakes = {
  dark: ["#7189a0", "#b5c9da", "#ffffff"],
  light: ["#a9c6d6", "#86aec5", "#5f93b1"],
} as const

const LANDSCAPE_ROWS = 11

/** Braille dots move a small flake by a quarter of a row, so it falls smoothly. */
const left = [0x01, 0x02, 0x04, 0x40]
const right = [0x08, 0x10, 0x20, 0x80]
const braille = (dots: number) => String.fromCharCode(0x2800 + dots)

/** The same number from 0 to 1 for the same flake, without keeping any state. */
function noise(i: number, salt: number): number {
  const v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453
  return v - Math.floor(v)
}

/** Height of the snow on the ground, from 1 to 4 half rows. */
function hill(col: number): number {
  return Math.max(1, 2 + Math.round(Math.sin(col / 9) * 0.8 + Math.sin(col / 23 + 1) * 0.9))
}

/** The bottom rows of `area` as half cells, a space where the sky shows.
 * Nothing is planted behind `hole`, and no tree is cut by its edge. */
export function landscape(area: Area, hole: Area): string[] {
  const { width } = area
  const rows = Math.max(0, Math.min(LANDSCAPE_ROWS, Math.floor(area.height / 2)))
  const height = rows * 2
  const dots = Array<string>(width * height).fill(" ")
  const zone = (from: number, to: number, free: number, first: number) => {
    const room = Math.min(rows, free) * 2
    if (to <= from || room <= 0) return
    const planted: { art: readonly string[]; at: number }[] = []
    let end = from
    for (let next = first, at = from; ; next++) {
      const art = winterArt.map((_, i) => winterArt[(next + i) % winterArt.length]!)
        // A trunk stands one half row deep in the snow, on a hill of up to four.
        .find(art => at + art[0]!.length <= to && art.length <= room - 3)
      if (!art) break
      planted.push({ art, at })
      end = at + art[0]!.length
      at = end + 2 + (next * 3) % 5
    }
    const shift = Math.floor((to - end) / 2)
    for (const { art, at } of planted) {
      const center = at + shift + Math.floor(art[0]!.length / 2)
      const top = height - hill(center) + 1 - art.length
      art.forEach((line, row) => {
        for (let col = 0; col < line.length; col++) {
          if (line[col] !== " ") dots[(top + row) * width + at + shift + col] = line[col]!
        }
      })
    }
    for (let col = from; col < to; col++) {
      const depth = Math.min(hill(col), room)
      for (let i = 1; i <= depth; i++) dots[(height - i) * width + col] = i === depth ? "-" : "="
    }
  }
  const start = Math.max(0, Math.min(width, hole.x - area.x))
  const stop = Math.max(start, Math.min(width, hole.x + hole.width - area.x))
  const below = area.y + area.height - Math.max(area.y, hole.y + hole.height)
  if (below >= rows) zone(0, width, rows, 0)
  else {
    zone(0, start, rows, 0)
    zone(start, stop, below, 0)
    zone(stop, width, rows, 2)
  }
  return dots
}

export class WinterScene {
  private time = 0
  private key = ""
  private dots: string[] = []

  tick(elapsed: number): void {
    this.time += elapsed
  }

  /** Paint over the empty background, before the chat. `hole` stays clear, so
   * no flake can be mistaken for a mark in the text. */
  draw(buf: OptimizedBuffer, area: Area, hole: Area, options: WinterOptions): void {
    const key = options.landscape ? [area.x, area.y, area.width, area.height, hole.x, hole.y, hole.width, hole.height].join("/") : ""
    if (key !== this.key) {
      this.key = key
      this.dots = key ? landscape(area, hole) : []
    }
    if (options.landscape) this.paintLandscape(buf, area, options)
    if (options.snow) this.paintSnow(buf, area, hole, options)
  }

  private paintLandscape(buf: OptimizedBuffer, area: Area, { light, background }: WinterOptions): void {
    const { width } = area
    const palette = inks[light ? "light" : "dark"]
    const beat = Math.floor(this.time / 800)
    const rows = this.dots.length / width / 2
    const top = area.y + area.height - rows
    const sky = color(background)
    const ink = (i: number) => {
      const dot = this.dots[i]!
      if (dot === " ") return sky
      const lit = (dot === "R" || dot === "Y" || dot === "B") && (i + beat) % 4 === 0
      return color(palette[lit ? "*" : dot]!)
    }
    for (let row = 0; row < rows; row++) {
      const upper = row * 2 * width
      const lower = upper + width
      for (let col = 0; col < width; col++) {
        const a = ink(upper + col)
        const b = ink(lower + col)
        if (a !== b) {
          buf.setCell(area.x + col, top + row, "▀", a, b)
          continue
        }
        // One native call for a run of the same color. The sky is already there.
        let end = col + 1
        while (end < width && ink(upper + end) === a && ink(lower + end) === a) end++
        if (a !== sky) fill(buf, area.x + col, top + row, end - col, 1, a)
        col = end - 1
      }
    }
  }

  private paintSnow(buf: OptimizedBuffer, area: Area, hole: Area, { light, background }: WinterOptions): void {
    const { width, height } = area
    const sky = color(background)
    const tints = flakes[light ? "light" : "dark"]
    const seconds = this.time / 1000
    const span = height * 4
    const sceneRow = height - this.dots.length / width / 2
    const count = Math.min(240, Math.round(width * height / 36))
    for (let i = 0; i < count; i++) {
      const size = i % 9 === 0 ? 2 : i % 3 === 0 ? 1 : 0
      const fallen = noise(i, 2) * span + seconds * (4 + size * 2 + noise(i, 1) * 3)
      // Each fall starts in another column.
      const lap = Math.floor(fallen / span)
      const y = Math.floor(fallen % span)
      const sway = Math.sin(seconds * (0.4 + noise(i, 3) * 0.5) + i) * (1 + size)
      const x = Math.floor(noise(i + lap * 241, 4) * width * 2 + sway)
      if (x < 0 || x >= width * 2) continue
      const col = x >> 1
      const row = y >> 2
      const cx = area.x + col
      const cy = area.y + row
      if (cx >= hole.x && cx < hole.x + hole.width && cy >= hole.y && cy < hole.y + hole.height) continue
      if (row >= sceneRow) {
        // Trees and hills stand in front of the snow.
        const dot = (row - sceneRow) * 2 * width + col
        if (this.dots[dot] !== " " || this.dots[dot + width] !== " ") continue
      }
      const step = y & 3
      const pair = Math.min(step, 2)
      const flake = size === 2 ? (i % 2 ? "❅" : "❆")
        : size === 1 ? braille(left[pair]! | right[pair]! | left[pair + 1]! | right[pair + 1]!)
        : braille((x & 1 ? right : left)[step]!)
      buf.setCell(cx, cy, flake, color(tints[size]!), sky)
    }
  }
}
