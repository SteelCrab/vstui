import type { OptimizedBuffer, RGBA } from "@opentui/core"
import { mascotPalette } from "../pixel-mascot"
import { color } from "../theme"

export const controller = [
  "     MMMM      ",
  "    M    MMM   ",
  "  IIIIIIIIIMI  ",
  " IWWWWWWWWWWWI ",
  "IWVVVVVVVVVVVWI",
  "IVVNVVVVVVVYVVI",
  "IVNNNVVVVVRVYVI",
  "IVVNVVVVVVVRVVI",
  "IVVVVHHHHHVVVVI",
  "IVVHHIIIIHHHVVI",
  "IHHII      IHHI",
  " II         II ",
]

export const star = ["  Y  ", " YYG ", "YYWYG", " GYG ", " Y G "]
export const gem = [" CCC ", "CWWBT", "CBBBT", " TBB ", "  T  "]
export const heart = [" R R ", "RWRRR", "RRRRR", " RRR ", "  R  "]
export const leaf = ["   LL", "L LLZ", "ZLZZ ", " Z   ", " Z   "]
export const moon = [" YY  ", "YW   ", "YY  G", "GYYY ", " GG  "]
export const ship = ["   W   ", "  WCW  ", "  WBW  ", " RWBWR ", "RRWWWRR", "  O O  "]
export const crate = ["GGGGG", "GsYsO", "GYsYO", "GsYsO", "OOOOO"]
export const flag = ["WRRRR", "WRRR ", "WRRRR", "W    ", "W    "]
export const cat = ["o   o", "ooooo", "o#o#o", "ow#wo", " www "]
export const paw = [" w w ", "w   w", " www ", "wwpww", " w w "]
export const ice = ["  W  ", "C W C", "WWWWW", "C W C", "  W  "]

const inks: Record<string, string> = {
  ...mascotPalette,
  I: "#130e32", D: "#151936", N: "#222951", S: "#364270", H: "#8481be",
  V: "#c8bbff", M: "#9871ed", P: "#f78ac9", W: "#fff9ed",
  C: "#83f4ff", B: "#4ba8ff", T: "#1762af", L: "#97f593", Z: "#26aa8d",
  R: "#ff5875", O: "#ef8650", Y: "#ffe77c", G: "#f5ab44",
}
const paints = Object.fromEntries(Object.entries(inks).map(([key, value]) => [key, color(value)]))

/** One terminal cell holds two square pixels. The same artwork works in --text and Kitty. */
export class Pixels {
  private readonly data: RGBA[]

  constructor(readonly width: number, readonly height: number) {
    this.data = Array<RGBA>(width * height)
  }

  clear(background: RGBA = paints.D!): void {
    this.data.fill(background)
  }

  rect(x: number, y: number, w: number, h: number, ink: string): void {
    const left = Math.max(0, x)
    const right = Math.min(this.width, x + w)
    if (right <= left) return
    const paint = paints[ink]!
    for (let row = Math.max(0, y); row < Math.min(this.height, y + h); row++) {
      this.data.fill(paint, row * this.width + left, row * this.width + right)
    }
  }

  sprite(x: number, y: number, art: readonly string[]): void {
    for (let row = 0; row < art.length; row++) {
      if (y + row < 0 || y + row >= this.height) continue
      const line = art[row]!
      for (let col = 0; col < line.length; col++) {
        if (x + col < 0 || x + col >= this.width) continue
        const paint = paints[line[col]!]
        if (paint) this.data[(y + row) * this.width + x + col] = paint
      }
    }
  }

  border(x: number, y: number, w: number, h: number, ink: string): void {
    this.rect(x, y, w, 1, ink)
    this.rect(x, y + h - 1, w, 1, ink)
    this.rect(x, y, 1, h, ink)
    this.rect(x + w - 1, y, 1, h, ink)
  }

  draw(buf: OptimizedBuffer, left: number, top: number, scale: 1 | 2 = 1): void {
    for (let row = 0; row < this.height * scale; row += 2) {
      const upper = Math.floor(row / scale) * this.width
      const lower = Math.floor((row + 1) / scale) * this.width
      for (let x = 0; x < this.width; x++) {
        const a = this.data[upper + x]!
        const b = this.data[lower + x]!
        if (a !== b) {
          buf.setCell(left + x * scale, top + row / 2, "▀", a, b)
          continue
        }
        // Solid runs, including every row at double size, take one native draw call.
        let end = x + 1
        while (end < this.width && this.data[upper + end] === a && this.data[lower + end] === a) end++
        buf.fillRect(left + x * scale, top + row / 2, (end - x) * scale, 1, a)
        x = end - 1
      }
    }
  }
}

const letters = [
  [" WWW ", "W   W", "WWWWW", "W   W", "W   W"],
  ["WWWW ", "W   W", "WWWW ", "W  W ", "W   W"],
  [" WWWW", "W    ", "W    ", "W    ", " WWWW"],
  [" WWW ", "W   W", "WWWWW", "W   W", "W   W"],
  ["WWWW ", "W   W", "W   W", "W   W", "WWWW "],
  ["WWWWW", "W    ", "WWWW ", "W    ", "WWWWW"],
]
export const wordmark = Array.from({ length: 5 }, (_, row) => letters.map(l => l[row]).join(" "))
