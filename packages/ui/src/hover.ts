// The hover: what the language knows about the symbol at the cursor or
// under the mouse, in a box over the editor.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width, wrap } from "./draw"
import type { KeyInput } from "./keymap"
import { color, theme } from "./theme"

export type HoverLine = { text: string; kind: "text" | "code" | "rule" }
export type HoverContent = { text: string; markdown: boolean }
/** A cell of the editor's text area. */
export type Cell = { row: number; col: number }

export const HOVER_WIDTH = 72
export const HOVER_HEIGHT = 12

/** Markdown as plain lines: code blocks kept as they are, marks of
 * emphasis, code and links taken away. */
export function markdownToText(md: string, markdown = true): HoverLine[] {
  const source = md.replace(/\r\n?/g, "\n").split("\n")
  if (!markdown) return source.map((t) => ({ text: t, kind: "text" }))
  const out: HoverLine[] = []
  let fence: string | null = null
  for (const line of source) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (fence !== null) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      else out.push({ text: line, kind: "code" })
      continue
    }
    if (marker) {
      fence = marker
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ text: "", kind: "rule" })
      continue
    }
    const blank = line.trim() === ""
    const last = out[out.length - 1]
    if (blank && (!last || (last.kind === "text" && last.text === ""))) continue
    out.push({ text: blank ? "" : inline(line.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/^\s*>\s?/, "")), kind: "text" })
  }
  while (out.length > 0 && out[out.length - 1]!.kind === "text" && out[out.length - 1]!.text === "") out.pop()
  return out
}

/** One line of markdown without its inline marks. */
function inline(line: string): string {
  return line
    .replace(/`([^`]*)`/g, (_, code: string) => code.replace(/[\\*_[\]()]/g, "\\$&"))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*/g, "$1$2")
    .replace(/(^|\W)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1$2")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1")
}

/** Lines that fit in `max` cells: text wraps at spaces, code is cut. */
export function hoverLines(lines: HoverLine[], max: number): HoverLine[] {
  return lines.flatMap((line): HoverLine[] => {
    if (line.kind === "rule") return [{ text: "─".repeat(max), kind: "rule" }]
    if (line.text === "") return [line]
    if (line.kind === "text") return wrap(line.text, max).map((t) => ({ text: t, kind: "text" }))
    const pieces: HoverLine[] = []
    let piece = ""
    for (const ch of line.text.replace(/\t/g, "    ")) {
      if (width(piece + ch) > max) {
        pieces.push({ text: piece, kind: "code" })
        piece = ""
      }
      piece += ch
    }
    pieces.push({ text: piece, kind: "code" })
    return pieces
  })
}

export class HoverModel {
  open = false
  /** Keys scroll it (Ctrl+K Ctrl+I a second time). */
  focused = false
  anchor: Cell = { row: 0, col: 0 }
  /** A mouse hover closes when the mouse moves away or a key is pressed. */
  source: "keyboard" | "mouse" = "keyboard"
  scroll = 0
  private content: HoverLine[] = []
  private wrapped: { width: number; lines: HoverLine[] } | null = null
  private height = HOVER_HEIGHT
  private textWidth = HOVER_WIDTH

  show(content: HoverContent, anchor: Cell, source: "keyboard" | "mouse"): void {
    this.content = markdownToText(content.text, content.markdown)
    this.wrapped = null
    this.open = this.content.some((l) => l.text.trim() !== "" || l.kind === "code")
    this.focused = false
    this.anchor = anchor
    this.source = source
    this.scroll = 0
  }

  close(): void {
    this.open = false
    this.focused = false
  }

  lines(max: number): HoverLine[] {
    if (this.wrapped?.width !== max) this.wrapped = { width: max, lines: hoverLines(this.content, max) }
    return this.wrapped.lines
  }

  /** The size it is drawn at, for scrolling. */
  layout(textWidth: number, height: number): void {
    this.textWidth = textWidth
    this.height = height
    this.scrollBy(0)
  }

  scrollBy(delta: number): void {
    const most = Math.max(0, this.lines(this.textWidth).length - this.height)
    this.scroll = Math.max(0, Math.min(most, this.scroll + delta))
  }

  /** A key while it is open; `false` lets the key through. */
  key(k: KeyInput): boolean {
    if (!this.open) return false
    if (k.name === "escape") {
      this.close()
      return true
    }
    if (!this.focused) return false
    const page = Math.max(1, this.height)
    const moves: Record<string, number> = { up: -1, down: 1, pageup: -page, pagedown: page, home: -Infinity, end: Infinity }
    const delta = moves[k.name]
    if (delta === undefined) return false
    this.scrollBy(delta === Infinity ? 1e9 : delta === -Infinity ? -1e9 : delta)
    return true
  }
}

/** The hover box, over the editor next to its anchor cell. */
export class HoverWidget extends Renderable {
  constructor(
    ctx: RenderContext,
    private readonly model: HoverModel,
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 10, height: 3, zIndex: 15, visible: false })
    this.onMouseScroll = (e) => {
      const dir = e.scroll?.direction
      if (dir === "up" || dir === "down") {
        this.model.scrollBy(dir === "up" ? -2 : 2)
        this.requestRender()
      }
    }
  }

  /** Where the box goes for an anchor at screen cell (x, y) in an area of
   * `room`: above the anchor when it fits there, else below. */
  place(x: number, y: number, room: { x: number; y: number; width: number; height: number }): void {
    const textWidth = Math.max(10, Math.min(HOVER_WIDTH, room.width - 4))
    const lines = this.model.lines(textWidth)
    const longest = Math.max(1, ...lines.map((l) => (l.kind === "rule" ? 1 : width(l.text))))
    const inner = Math.min(textWidth, longest)
    const above = y - room.y
    const below = room.y + room.height - y - 1
    const fits = Math.min(lines.length, HOVER_HEIGHT)
    const up = above >= fits + 2 || above > below
    const rows = Math.max(1, Math.min(fits, (up ? above : below) - 2))
    this.model.layout(inner, rows)
    this.width = inner + 2
    this.height = rows + 2
    this.left = Math.max(room.x, Math.min(x, room.x + room.width - this.width))
    this.top = up ? y - this.height : y + 1
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.hoverBg)
    const border = color(this.model.focused ? theme.accent : theme.hoverBorder)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const inner = this.width - 2
    buf.drawText(`╭${"─".repeat(inner)}╮`, this.x, this.y, border, bg)
    buf.drawText(`╰${"─".repeat(inner)}╯`, this.x, this.y + this.height - 1, border, bg)
    const lines = this.model.lines(inner)
    for (let row = 0; row < this.height - 2; row++) {
      const y = this.y + 1 + row
      buf.drawText("│", this.x, y, border, bg)
      buf.drawText("│", this.x + this.width - 1, y, border, bg)
      const line = lines[this.model.scroll + row]
      if (!line) continue
      const fg = color(line.kind === "code" ? theme.accent : line.kind === "rule" ? theme.hoverBorder : theme.hoverFg)
      text(buf, this.x + 1, y, line.kind === "rule" ? "─".repeat(inner) : line.text, inner, fg, bg)
    }
    if (lines.length > this.height - 2) {
      const more = `${this.model.scroll + 1}-${Math.min(lines.length, this.model.scroll + this.height - 2)}/${lines.length}`
      text(buf, this.x + this.width - 2 - width(more), this.y + this.height - 1, more, inner, color(theme.dim), bg)
    }
  }
}
