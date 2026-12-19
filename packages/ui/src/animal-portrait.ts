import type { Canvas } from "@napi-rs/canvas"
import { graphics } from "./workspace-graphic"
import type { IconStyle } from "./workspace-layout"

export const portraits = {
  bear: [" ◉        ◉ ", " ╭────────╮ ", " │ ●    ● │ ", " │   ▾    │ ", " ╰───┴────╯ "],
  sheep: ["  ◯◯◯◯◯◯    ", " ◯╭──────╮◯ ", "◀ │ ◉  ◉ │ ▶", "  ╰╮    ╭╯  ", "   ╰─⌣──╯   "],
}

const cache = new Map<IconStyle, Canvas>()

/** The same small, transparent artwork for the welcome screen, Dock and preset picker. */
export function animalPortrait(style: IconStyle): Canvas | undefined {
  if (style !== "bear" && style !== "sheep") return
  const cached = cache.get(style)
  if (cached) return cached
  const mod = graphics()
  if (!mod) return
  const image = mod.createCanvas(192, 192)
  const ctx = image.getContext("2d")
  ctx.scale(2, 2)
  ctx.lineCap = ctx.lineJoin = "round"
  const oval = (x: number, y: number, w: number, h: number, color: string, angle = 0) => {
    ctx.beginPath()
    ctx.ellipse(x, y, w, h, angle, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }
  const shape = (d: string, fill: string, outline?: string, line = 1.6) => {
    const path = new mod.Path2D(d)
    ctx.fillStyle = fill
    ctx.fill(path)
    if (outline) {
      ctx.strokeStyle = outline
      ctx.lineWidth = line
      ctx.stroke(path)
    }
  }
  if (style === "bear") {
    const cocoa = "#452623"
    const cream = "#fff1d2"
    for (const x of [21, 75]) {
      oval(x, 24, 15, 15, "#794127")
      oval(x, 24, 13.5, 13.5, "#d98b50")
      oval(x, 25, 8.5, 8.5, "#9b4d36")
      oval(x, 26, 6.6, 6, "#ffb395")
    }
    shape("M8 56 C8 29 25 17 48 17 S88 29 88 56 C88 79 68 86 48 86 S8 79 8 56Z", "#dd9253", "#814329", 2)
    shape("M10 58 C15 83 81 83 86 58 Q85 84 48 84 Q11 84 10 58Z", "#c77740")
    oval(48, 65, 17, 13, cream)
    for (const side of [-1, 1]) {
      const x = 48 + side * 17
      oval(x, 48, 4.4, 5.4, cocoa)
      oval(x - 1.3, 46.2, 1.45, 1.45, "#ffffff")
      oval(48 + side * 26, 59, 6.5, 3.7, "#ffaba0")
      oval(48 + side * 16, 36, 4, 1.9, cream, -side * 0.22)
    }
    shape("M42 59 C42 55 54 55 54 59 C54 62 50 65 48 65 C46 65 42 62 42 59Z", cocoa)
    shape("M48 63V67 M40 68 Q43 73 48 67 Q53 73 56 68", "transparent", cocoa, 2.3)
  } else {
    const ink = "#262932"
    const wool = "#fffae9"
    for (const side of [-1, 1]) {
      oval(48 + side * 33, 46, 8, 16, "#b5cbbd", -side * 0.79)
      oval(48 + side * 33, 46, 6.5, 14.5, ink, -side * 0.79)
      oval(48 + side * 35, 49, 3, 9, "#95646a", -side * 0.79)
    }
    shape("M20 38 C20 16 76 16 76 38 Q76 88 48 88 Q20 88 20 38Z", ink, "#b5cbbd", 1.4)
    oval(48, 70, 20, 16, "#3b3e49")
    for (const side of [-1, 1]) {
      const x = 48 + side * 9
      oval(x, 47, 8.25, 10.5, "#fffffa")
      oval(x - 1.4, 48, 4.3, 5.7, "#16171c")
      oval(x - 2.5, 46, 1.5, 1.6, "#ffffff")
      oval(48 + side * 17, 60, 4, 2.3, "#f3a898")
      oval(48 + side * 5, 67, 2.3, 3, "#141620", side * 0.45)
    }
    shape("M42 75 Q48 81 55 74", "transparent", wool, 2.2)
    shape("M16 26 Q15 17 25 16 Q29 6 39 10 Q49 0 58 10 Q71 8 72 18 C89 21 81 43 67 37 Q59 42 51 35 Q43 42 35 36 C20 46 8 35 16 26Z", wool, "#b5cbbd", 1.6)
    shape("M36 21 C37 11 53 12 51 20 C50 25 43 24 44 20", "transparent", "#ead9b7", 2.5)
  }
  cache.set(style, image)
  return image
}
