// A screen of the test renderer as an SVG image: the cells' colors and text,
// the images on it (the activity bar icons) as embedded PNGs, and a window
// frame with a title. The SVG loads nothing from outside, so GitHub shows it
// in an <img>. Every run of text is stretched to its cells, so the grid stays
// aligned whatever monospace font the viewer has.

import { deflateSync } from "node:zlib"
import { ImageRenderable, TextAttributes, type NativeImage, type Renderable, type RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"
import { loadIconMasks, type Mask } from "../src/activity-icons"
import { iconSet, type ActivityItem } from "../src/panels"
import { symbolIcon } from "../src/outline"

/** A cell in SVG pixels. */
const CELL_W = 9
const CELL_H = 18
const FONT_SIZE = 15
/** From a row's top to the text baseline. */
const BASELINE = 13.5
const TITLE_H = 30
const RADIUS = 10
const FONT = "'JetBrains Mono', 'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace"

export type FrameOptions = {
  /** The window title. */
  title: string
  /** The frame's colors: a dark or a light title bar. */
  dark: boolean
  /** The editor cursor's color, drawn as a bar where the terminal cursor shows. */
  cursor: string
}

// PNG -------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** RGBA pixels, `stride` bytes per row, as a PNG file. */
export function encodePng(rgba: Uint8Array, width: number, height: number, stride = width * 4): Uint8Array {
  const row = width * 4 + 1
  const raw = new Uint8Array(row * height)
  // Filter type 0 (none) on each row.
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, y * stride + width * 4), y * row + 1)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8) // 8 bits, RGBA, deflate, no filter set, no interlace
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw, { level: 9 }))),
    pngChunk("IEND", new Uint8Array()),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const dataUri = (png: Uint8Array) => `data:image/png;base64,${Buffer.from(png).toString("base64")}`

// Cells -----------------------------------------------------------------

const hex = (c: RGBA) => `#${c.toInts().slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}`

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)
}

const px = (n: number) => Number(n.toFixed(2))

/** Block elements drawn as rectangles, as terminals do: [left, top, width, height, opacity] in cells. */
const BLOCKS: Record<string, [number, number, number, number, number]> = {
  "█": [0, 0, 1, 1, 1],
  "▀": [0, 0, 1, 0.5, 1],
  "▄": [0, 0.5, 1, 0.5, 1],
  "▌": [0, 0, 0.5, 1, 1],
  "▐": [0.5, 0, 0.5, 1, 1],
  "▏": [0, 0, 1 / 8, 1, 1],
  "▎": [0, 0, 2 / 8, 1, 1],
  "▍": [0, 0, 3 / 8, 1, 1],
  "▋": [0, 0, 5 / 8, 1, 1],
  "▊": [0, 0, 6 / 8, 1, 1],
  "▉": [0, 0, 7 / 8, 1, 1],
  "▕": [7 / 8, 0, 1 / 8, 1, 1],
  "▔": [0, 0, 1, 1 / 8, 1],
  "▁": [0, 7 / 8, 1, 1 / 8, 1],
  "░": [0, 0, 1, 1, 0.25],
  "▒": [0, 0, 1, 1, 0.5],
  "▓": [0, 0, 1, 1, 0.75],
}

/** Light box drawing lines: which of left, right, up, down each has. */
const LINES: Record<string, [boolean, boolean, boolean, boolean]> = {
  "─": [true, true, false, false],
  "│": [false, false, true, true],
  "┌": [false, true, false, true],
  "╭": [false, true, false, true],
  "┐": [true, false, false, true],
  "╮": [true, false, false, true],
  "└": [false, true, true, false],
  "╰": [false, true, true, false],
  "┘": [true, false, true, false],
  "╯": [true, false, true, false],
  "├": [false, true, true, true],
  "┤": [true, false, true, true],
  "┬": [true, true, false, true],
  "┴": [true, true, true, false],
  "┼": [true, true, true, true],
}

/** Nerd Font codicons (private use area) drawn from the activity bar's
 * icon files, as a terminal with a Nerd Font shows them. */
const CODICONS: Map<string, ActivityItem> = new Map(
  Object.entries(iconSet("nerd").glyph).map(([item, glyph]) => [glyph, item as ActivityItem]),
)
let masks: Record<string, Mask> | null | undefined

/** The codicons of symbol kinds (Outline, breadcrumbs) have no icon file:
 * they are drawn as the letter the UI shows without a Nerd Font. */
const SYMBOL_LETTERS: Map<string, string> = new Map(Array.from({ length: 26 }, (_, i) => [symbolIcon(i + 1, true), symbolIcon(i + 1, false)]))

function codiconPng(item: ActivityItem, fg: string): Uint8Array | null {
  masks ??= loadIconMasks([...CODICONS.values()])
  const mask = masks?.[item]
  if (!mask) return null
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16))
  const rgba = new Uint8Array(mask.width * mask.height * 4)
  for (let i = 0; i < mask.alpha.length; i++) rgba.set([r!, g!, b!, mask.alpha[i]!], i * 4)
  return encodePng(rgba, mask.width, mask.height)
}

type Style = { fg: string; bg: string; bold: boolean; italic: boolean; underline: boolean; dim: boolean; strike: boolean; hidden: boolean }

function styleOf(span: { fg: RGBA; bg: RGBA; attributes: number }): Style {
  const a = span.attributes
  const inverse = (a & TextAttributes.INVERSE) !== 0
  const [fg, bg] = inverse ? [hex(span.bg), hex(span.fg)] : [hex(span.fg), hex(span.bg)]
  return {
    fg,
    bg,
    bold: (a & TextAttributes.BOLD) !== 0,
    italic: (a & TextAttributes.ITALIC) !== 0,
    underline: (a & TextAttributes.UNDERLINE) !== 0,
    dim: (a & TextAttributes.DIM) !== 0,
    strike: (a & TextAttributes.STRIKETHROUGH) !== 0,
    hidden: (a & TextAttributes.HIDDEN) !== 0,
  }
}

function textAttrs(s: Style): string {
  let out = ` fill="${s.fg}"`
  if (s.bold) out += ` font-weight="bold"`
  if (s.italic) out += ` font-style="italic"`
  if (s.dim) out += ` opacity="0.6"`
  const deco = [s.underline && "underline", s.strike && "line-through"].filter(Boolean).join(" ")
  if (deco) out += ` text-decoration="${deco}"`
  return out
}

/** Rectangles of one color, merged along rows and then down columns. */
function backgrounds(rows: { x: number; w: number; color: string }[][]): { x: number; y: number; w: number; h: number; color: string }[] {
  const done: { x: number; y: number; w: number; h: number; color: string }[] = []
  let open = new Map<string, { x: number; y: number; w: number; h: number; color: string }>()
  rows.forEach((runs, y) => {
    const next = new Map<string, { x: number; y: number; w: number; h: number; color: string }>()
    for (const run of runs) {
      const key = `${run.x},${run.w},${run.color}`
      const above = open.get(key)
      if (above) {
        above.h++
        open.delete(key)
        next.set(key, above)
      } else next.set(key, { ...run, y, h: 1 })
    }
    done.push(...open.values())
    open = next
  })
  done.push(...open.values())
  return done
}

/** The most common background: the one under the whole screen. */
function commonColor(rows: { w: number; color: string }[][]): string {
  const cells = new Map<string, number>()
  for (const runs of rows) for (const r of runs) cells.set(r.color, (cells.get(r.color) ?? 0) + r.w)
  return [...cells.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "#000000"
}

/** The screen of `t` as an SVG document. */
export function frameSvg(t: TestRendererSetup, options: FrameOptions): string {
  const frame = t.captureSpans()
  const width = frame.cols * CELL_W
  const height = TITLE_H + frame.rows * CELL_H

  // Images the renderer draws with Kitty graphics, at their cell boxes. The
  // test renderer puts a preview of each in block characters in its cells:
  // those cells get the image, not the text.
  const images: string[] = []
  const covered = new Set<string>()
  const walk = (node: Renderable) => {
    if (!node.visible) return
    if (node instanceof ImageRenderable && node.source !== undefined) {
      const raw = (node.source as NativeImage).raw("rgba8")
      const png = encodePng(raw.data, raw.width, raw.height, raw.stride)
      images.push(
        `<image x="${px(node.x * CELL_W)}" y="${px(TITLE_H + node.y * CELL_H)}" width="${px(node.width * CELL_W)}" height="${px(node.height * CELL_H)}" preserveAspectRatio="none" href="${dataUri(png)}"/>`,
      )
      for (let y = node.y; y < node.y + node.height; y++) for (let x = node.x; x < node.x + node.width; x++) covered.add(`${x},${y}`)
    }
    for (const child of node.getChildren()) walk(child as Renderable)
  }
  walk(t.renderer.root)
  const runs: { x: number; w: number; color: string }[][] = []
  const fg: string[] = []
  const warnings = new Set<string>()

  frame.lines.forEach((line, row) => {
    const top = TITLE_H + row * CELL_H
    const baseline = px(top + BASELINE)
    const rowRuns: { x: number; w: number; color: string }[] = []
    let col = 0
    for (const span of line.spans) {
      const s = styleOf(span)
      const last = rowRuns[rowRuns.length - 1]
      if (last && last.color === s.bg && last.x + last.w === col) last.w += span.width
      else rowRuns.push({ x: col, w: span.width, color: s.bg })
      if (s.hidden) {
        col += span.width
        continue
      }
      // ASCII runs go out whole; any other character on its own, in its cells.
      // A run is cut at two or more spaces: no viewer can then collapse them.
      let run = ""
      let runStart = col
      const flush = () => {
        for (const part of run.matchAll(/\S+(?: \S+)*/g)) {
          const x = (runStart + part.index) * CELL_W
          fg.push(
            `<text x="${px(x)}" y="${baseline}" textLength="${px(part[0].length * CELL_W)}" lengthAdjust="spacingAndGlyphs"${textAttrs(s)}>${escape(part[0])}</text>`,
          )
        }
        if (run && !run.trim() && s.underline) {
          fg.push(`<rect x="${px(runStart * CELL_W)}" y="${px(top + CELL_H - 2)}" width="${px(run.length * CELL_W)}" height="1" fill="${s.fg}"/>`)
        }
        run = ""
      }
      for (const glyph of span.text) {
        const ch = SYMBOL_LETTERS.get(glyph) ?? glyph
        const w = Bun.stringWidth(ch)
        if (covered.has(`${col},${row}`)) {
          flush()
          col += w
          continue
        }
        if (w === 1 && ch >= " " && ch <= "~") {
          if (!run) runStart = col
          run += ch
          col += 1
          continue
        }
        flush()
        const x = col * CELL_W
        const block = BLOCKS[ch]
        const lines = LINES[ch]
        const codicon = CODICONS.get(ch)
        if (block) {
          const [l, tp, bw, bh, opacity] = block
          fg.push(
            `<rect x="${px(x + l * CELL_W)}" y="${px(top + tp * CELL_H)}" width="${px(bw * CELL_W)}" height="${px(bh * CELL_H)}" fill="${s.fg}"${opacity < 1 ? ` opacity="${opacity}"` : ""}/>`,
          )
        } else if (lines) {
          const [left, right, up, down] = lines
          const cx = px(x + CELL_W / 2)
          const cy = px(top + CELL_H / 2)
          const d = [
            left || right ? `M${px(left ? x : cx)} ${cy}H${px(right ? x + CELL_W : cx)}` : "",
            up || down ? `M${cx} ${px(up ? top : cy)}V${px(down ? top + CELL_H : cy)}` : "",
          ].join("")
          fg.push(`<path d="${d}" stroke="${s.fg}" stroke-width="1" fill="none"/>`)
        } else if (codicon) {
          const png = codiconPng(codicon, s.fg)
          // A Nerd Font draws a codicon a little wider than a cell: it takes
          // the space after it, as the UI leaves one.
          const size = CELL_H * 0.8
          if (png) {
            fg.push(
              `<image x="${px(x + (CELL_W * 1.6 - size) / 2)}" y="${px(top + (CELL_H - size) / 2)}" width="${px(size)}" height="${px(size)}" href="${dataUri(png)}"/>`,
            )
          }
        } else if (ch.trim()) {
          if (/[-]/.test(ch)) warnings.add(`unknown private use character U+${ch.codePointAt(0)!.toString(16)}`)
          fg.push(`<text x="${px(x + (w * CELL_W) / 2)}" y="${baseline}" text-anchor="middle"${textAttrs(s)}>${escape(ch)}</text>`)
        }
        col += w
      }
      flush()
    }
    if (col !== frame.cols) warnings.add(`row ${row} has ${col} cells, not ${frame.cols}`)
    runs.push(rowRuns)
  })

  // The terminal cursor, as VS Code's line cursor. Its position is 1-based.
  const cursor = t.renderer.getCursorState()
  const cursorRect = cursor.visible
    ? `<rect x="${px((cursor.x - 1) * CELL_W)}" y="${px(TITLE_H + (cursor.y - 1) * CELL_H)}" width="2" height="${CELL_H}" fill="${options.cursor}"/>`
    : ""

  for (const w of warnings) console.warn(`  warning: ${w}`)

  const base = commonColor(runs)
  const rects = backgrounds(runs)
    .filter((r) => r.color !== base)
    .map(
      (r) =>
        `<rect x="${px(r.x * CELL_W)}" y="${px(TITLE_H + r.y * CELL_H)}" width="${px(r.w * CELL_W)}" height="${px(r.h * CELL_H)}" fill="${r.color}"/>`,
    )
  const [barBg, barFg, dot, border] = options.dark ? ["#2c2c2c", "#cccccc", "#5a5a5a", "#454545"] : ["#e3e3e3", "#3b3b3b", "#b4b4b4", "#c8c8c8"]
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(options.title)}">`,
    `<title>${escape(options.title)}</title>`,
    `<defs><clipPath id="window"><rect width="${width}" height="${height}" rx="${RADIUS}"/></clipPath></defs>`,
    `<g clip-path="url(#window)">`,
    `<rect width="${width}" height="${TITLE_H}" fill="${barBg}"/>`,
    ...[0, 1, 2].map((i) => `<circle cx="${18 + i * 20}" cy="${TITLE_H / 2}" r="6" fill="${dot}"/>`),
    `<text x="${width / 2}" y="${TITLE_H / 2 + 5}" text-anchor="middle" font-family="${FONT}" font-size="13" fill="${barFg}">${escape(options.title)}</text>`,
    `<rect y="${TITLE_H}" width="${width}" height="${height - TITLE_H}" fill="${base}"/>`,
    `<g shape-rendering="crispEdges">`,
    ...rects,
    `</g>`,
    // A terminal draws each character in its cell: no ligatures such as -> as an arrow.
    `<g font-family="${FONT}" font-size="${FONT_SIZE}" xml:space="preserve" style="font-variant-ligatures:none;font-feature-settings:'liga' 0,'calt' 0">`,
    ...fg,
    `</g>`,
    ...images,
    cursorRect,
    `</g>`,
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${RADIUS}" fill="none" stroke="${border}"/>`,
    `</svg>`,
    "",
  ].join("\n")
}
