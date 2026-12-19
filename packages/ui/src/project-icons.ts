import type { Path2D, SKRSContext2D } from "@napi-rs/canvas"
import { font, roundedBox } from "./workspace-graphic"

export const projectColors: readonly string[] = [
  "#3164D8", "#C25025", "#087970", "#8C43BD", "#C33472", "#26804A",
  "#5449CA", "#CA3846", "#A7640D", "#08769E", "#7150AF", "#51627A",
]

/** The same root keeps its color when renamed, moved in the list or reopened. */
export function projectColor(path: string, iconColor?: string): string {
  if (iconColor && /^#[0-9a-f]{6}$/i.test(iconColor)) return iconColor
  let hash = 0
  for (let i = 0; i < path.length; i++) hash = (Math.imul(hash, 31) + path.charCodeAt(i)) >>> 0
  return projectColors[hash % projectColors.length]!
}

type Mark = { fill?: string; line?: string; detail?: string; detailWidth?: number }
const face = "M8 12v1.6M16 12v1.6M10 16.7q2 2 4 0"

// Original 24-unit paths. Keep the first ten symbols in the existing menu order.
const marks: Record<string, Mark> = {
  "◆": { fill: "M12 1L23 12 12 23 1 12Z" },
  "✦": { fill: "M12 0Q14 10 24 12Q14 14 12 24Q10 14 0 12Q10 10 12 0Z" },
  "●": { fill: "M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2Z" },
  "🐈": {
    fill: "M2 12L2 3Q2 0 5 2L10 6Q12 5 14 6L19 2Q22 0 22 3V12Q26 22 12 22Q-2 22 2 12Z",
    detail: face,
  },
  "🐶": {
    fill: "M12 3.4C7.9 3.4 7.8 5.4 6.6 9.6L4.8 15.3C3.7 19.4 7.4 21.7 12 21.7S20.3 19.4 19.2 15.3L17.4 9.6C16.2 5.4 16.1 3.4 12 3.4Z"
      + "M7.4 3.6C4.8 1.1.6 5.4.2 12.6C0 17.4 3.2 17.5 4.2 13.5L5.7 8Q6.5 4.8 7.4 3.6Z"
      + "M16.6 3.6C19.2 1.1 23.4 5.4 23.8 12.6C24 17.4 20.8 17.5 19.8 13.5L18.3 8Q17.5 4.8 16.6 3.6Z",
    detail: "M8.6 10.2V11.6M15.4 10.2V11.6M10.9 14.2H13.1L12 15.3ZM12 15.3V16.7M8.8 17Q10 18.8 12 16.7Q14 18.8 15.2 17",
    detailWidth: 1.5,
  },
  "🦀": {
    fill: "M4 12Q12 6 20 12V17Q12 23 4 17ZM2 3L4 6L7 3Q8 11 3 10Q-1 9 2 3ZM22 3L20 6L17 3Q16 11 21 10Q25 9 22 3Z",
    line: "M4 9L7 13M20 9L17 13M5 13H1M19 13H23M5 17L2 20M19 17L22 20",
    detail: "M9 13V14M15 13V14",
  },
  "🌱": {
    fill: "M12 13Q11 2 23 2Q23 13 12 13ZM12 16Q1 16 1 6Q12 6 12 16Z",
    line: "M12 11V22",
  },
  "🚀": {
    fill: "M5 12Q9 1 23 1Q23 15 12 19L11 23L8 16L1 13ZM4 16Q0 19 1 23Q5 23 8 20Z",
    detail: "M15 7.5a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2Z",
  },
  "🎨": {
    fill: "M12 1C-2 1 -3 22 11 23Q17 23 14 19Q11 14 18 15C26 16 25 1 12 1Z",
    detail: "M6 13v.8M8 7v.8M14 5v.8M19 9v.8",
  },
  "🔧": {
    fill: "M11 10Q9 0 19 1L15 6L18 9L23 5Q24 15 14 13L6 22Q1 25 1 19Z",
    detail: "M5 19h.1",
  },
  "🐱": {
    fill: "M5 14Q3 21 1 17Q-1 9 5 5Q8 3 11 6L15 6L20 2Q23 0 22 7V14Q23 22 12 22Q4 22 5 14Z",
    detail: face + "M10 5Q7 7 5 15M16 6Q20 7 22 12",
  },
  "📁": { line: "M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18ZM2 10H22" },
  "⑂": { line: "M6 2a3 3 0 1 0 0 6a3 3 0 1 0 0-6ZM6 16a3 3 0 1 0 0 6a3 3 0 1 0 0-6ZM18 4a3 3 0 1 0 0 6a3 3 0 1 0 0-6ZM6 8V16M18 10C18 15 7 11 6 16" },
  "</>": { line: "M6 6L1 12L6 18M18 6L23 12L18 18M14 3L10 21" },
  ">_": { line: "M3 4L11 12L3 20M13 20H22" },
  "{}": { line: "M9 2Q5 2 5 7Q5 12 2 12Q5 12 5 17Q5 22 9 22M15 2Q19 2 19 7Q19 12 22 12Q19 12 19 17Q19 22 15 22" },
  "🤖": {
    line: "M12 2V7M1 12V16M23 12V16",
    fill: "M7 6H17Q21 6 21 10V17Q21 21 17 21H7Q3 21 3 17V10Q3 6 7 6Z",
    detail: "M8 12V15M16 12V15",
  },
  "💬": {
    fill: "M5 3H19Q23 3 23 7V15Q23 19 19 19H12L5 23V19Q1 19 1 15V7Q1 3 5 3Z",
    detail: "M6 11H6.2M12 11H12.2M18 11H18.2",
  },
  "📦": { line: "M12 1L22 6V18L12 23L2 18V6ZM2 6L12 11L22 6M12 11V23M7 4L17 9V13" },
  "🌐": { line: "M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2ZM2 12H22M12 2C6 5 6 19 12 22C18 19 18 5 12 2Z" },
  "⚡": { fill: "M14 0L2 14H10L8 24L22 9H13Z" },
  "★": { fill: "M12 0L15.5 8L24 9L17.5 15L19 23L12 19L5 23L6.5 15L0 9L8.5 8Z" },
  "♥": { fill: "M12 22C-10 9 6 -4 12 6C18 -4 34 9 12 22Z" },
  "☁": { fill: "M5 20C-1 20 -2 11 4 10C4 1 17 0 19 10C26 10 26 20 19 20Z" },
  "🔥": { fill: "M12 23C6 23 0 16 6 8L8 12Q13 7 10 0Q20 4 17 13L20 9C24 19 17 23 12 23Z", detail: "M11 23Q9 19 13 15Q16 20 13 23" },
  "🗄": { line: "M3 6C3 1 21 1 21 6C21 11 3 11 3 6ZM3 6V18C3 23 21 23 21 18V6M3 12C3 17 21 17 21 12" },
  "🔒": { line: "M6 11V8A6 6 0 0 1 18 8V11", fill: "M5 10H19Q21 10 21 12V20Q21 22 19 22H5Q3 22 3 20V12Q3 10 5 10Z", detail: "M12 15V18" },
  "📱": { line: "M8 2H16Q19 2 19 5V19Q19 22 16 22H8Q5 22 5 19V5Q5 2 8 2ZM11 18H13" },
  "🖥": { line: "M4 4H20Q22 4 22 6V15Q22 17 20 17H4Q2 17 2 15V6Q2 4 4 4ZM12 17V21M8 21H16" },
  "♫": { fill: "M7 6L21 2V17C21 22 13 22 13 18Q13 14 18 14V8L10 10V19C10 24 2 24 2 20Q2 16 7 16Z" },
  "📄": { line: "M5 2H14L20 8V22H5ZM14 2V8H20M9 13H16M9 17H14" },
  "🧪": { line: "M8 2H16M9 2V10L3 19Q2 22 6 22H18Q22 22 21 19L15 10V2M6 15H18" },
}

export const projectMarks: readonly string[] = Object.keys(marks)

// Menu commands use the same tiles but are not project presets.
const menuMarks: Record<string, Mark> = {
  "+": { line: "M12 3V21M3 12H21" },
  "−": { line: "M3 12H21" },
  "×": { line: "M5 5L19 19M5 19L19 5" },
  "✎": { line: "M3 16L16 3Q17 2 18 3L21 6Q22 7 21 8L8 21H3ZM13 6L18 11" },
}

// Only built-in artwork reaches the vector parser. Load it lazily so a
// text-only terminal can open a project without the native canvas module.
const paths = new Map<string, Path2D>()
function path(source: string): Path2D {
  const cached = paths.get(source)
  if (cached) return cached
  const { Path2D } = require("@napi-rs/canvas") as typeof import("@napi-rs/canvas")
  const result = new Path2D(source)
  paths.set(source, result)
  return result
}

function ink(color: string): string {
  const value = Number.parseInt(color.slice(1), 16)
  const channel = (n: number) => {
    const c = n / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(value >> 16) + 0.7152 * channel((value >> 8) & 255) + 0.0722 * channel(value & 255)
  return luminance > 0.2 ? "#15141D" : "#FFFFFF"
}

export function drawProjectIcon(ctx: SKRSContext2D, icon: string, color: string, x: number, y: number, size: number): void {
  if (size <= 0) return
  const symbol = icon || "📁"
  const mark = Object.hasOwn(marks, symbol) ? marks[symbol] : Object.hasOwn(menuMarks, symbol) ? menuMarks[symbol] : undefined
  const fg = ink(color)
  ctx.save()
  ctx.translate(x - size / 2, y - size / 2)
  ctx.scale(size / 32, size / 32)
  roundedBox(ctx, 0, 0, 32, 32, 9, color)
  ctx.clip()
  ctx.lineWidth = 1.5
  ctx.strokeStyle = fg + "33"
  ctx.stroke()
  ctx.fillStyle = ctx.strokeStyle = fg
  if (mark) {
    ctx.translate(4, 4)
    ctx.lineJoin = ctx.lineCap = "round"
    ctx.lineWidth = 2.35
    if (mark.fill) ctx.fill(path(mark.fill))
    if (mark.line) ctx.stroke(path(mark.line))
    if (mark.detail) {
      ctx.strokeStyle = color
      ctx.lineWidth = mark.detailWidth ?? ctx.lineWidth
      ctx.stroke(path(mark.detail))
    }
  } else {
    const fixed = { family: undefined, scale: 100 }
    ctx.font = font(22, 700, fixed)
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    let metrics = ctx.measureText(symbol)
    if (metrics.width > 27) {
      ctx.font = font(Math.max(12, 22 * 27 / metrics.width), 700, fixed)
      metrics = ctx.measureText(symbol)
    }
    const center = 16 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
    ctx.fillText(symbol, 16, center, 27)
  }
  ctx.restore()
}
