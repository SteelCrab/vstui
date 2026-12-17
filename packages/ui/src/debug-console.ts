// The DEBUG CONSOLE tab of the panel: what the program and the debug
// adapter print, and a line to evaluate expressions in the stopped frame.

import type { OptimizedBuffer } from "@opentui/core"
import { clean } from "./agents-view"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { LineInput } from "./line-input"
import type { PanelContent } from "./panel"
import { color, theme } from "./theme"

/** Lines kept; older ones are dropped. */
export const MAX_LINES = 5000
/** Chars kept of a line: a line without an end keeps its last ones. */
export const MAX_LINE_CHARS = 10_000

/** `category` is the adapter's (stdout, stderr, console, important), or
 * `input` for an echoed expression and `result` for its value. */
export type ConsoleLine = { category: string; text: string }

export type ConsoleIntent = { kind: "evaluate"; expression: string } | { kind: "close" }

/** VS Code's DEBUG CONSOLE colors by category, from the theme that
 * applies: stderr is an error, the adapter's own messages a warning. */
export function categoryColor(category: string): string {
  switch (category) {
    case "stderr":
      return theme.debugConsoleError
    case "console":
      return theme.debugConsoleWarning
    case "important":
      return theme.debugConsoleInfo
    case "input":
      return theme.dim
    default:
      return theme.fg
  }
}

/** The last `MAX_LINE_CHARS` chars of a line. */
function keep(text: string): string {
  return text.length > MAX_LINE_CHARS ? text.slice(-MAX_LINE_CHARS) : text
}

export class DebugConsoleModel {
  lines: ConsoleLine[] = []
  readonly input = new LineInput()
  /** The last line has no end yet: output goes on in it. */
  private open = false
  private history: string[] = []
  /** Index into `history` while going through it; its length when not. */
  private historyAt = 0
  /** Rows scrolled up from the end. */
  scroll = 0

  /** Adds output as a terminal shows it: escapes dropped, and a bare
   * carriage return starts its line again. */
  append(category: string, output: string): void {
    const parts = output.replace(/\r\n/g, "\n").split("\n")
    const ended = parts.at(-1) === ""
    if (ended) parts.pop()
    parts.forEach((part, i) => {
      const cr = part.lastIndexOf("\r")
      const text = clean(cr >= 0 ? part.slice(cr + 1) : part)
      const last = this.lines.at(-1)
      if (i === 0 && this.open && last?.category === category) last.text = keep(cr >= 0 ? text : last.text + text)
      else this.lines.push({ category, text: keep(text) })
    })
    this.open = parts.length > 0 && !ended
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES)
  }

  clear(): void {
    this.lines = []
    this.open = false
    this.scroll = 0
  }

  key(k: KeyInput): ConsoleIntent | null {
    switch (k.name) {
      case "escape":
        return { kind: "close" }
      case "return":
      case "enter": {
        const expression = this.input.text.trim()
        if (!expression) return null
        this.input.set("")
        if (this.history.at(-1) !== expression) this.history.push(expression)
        this.historyAt = this.history.length
        this.open = false
        this.append("input", `> ${expression}\n`)
        this.scroll = 0
        return { kind: "evaluate", expression }
      }
      case "up":
      case "down": {
        const at = Math.max(0, Math.min(this.history.length, this.historyAt + (k.name === "up" ? -1 : 1)))
        this.historyAt = at
        this.input.set(this.history[at] ?? "")
        return null
      }
      case "pageup":
        this.scroll += 5
        return null
      case "pagedown":
        this.scroll = Math.max(0, this.scroll - 5)
        return null
    }
    if (k.ctrl && k.name === "l") {
      this.clear()
      return null
    }
    this.input.key(k)
    return null
  }
}

export class DebugConsoleContent implements PanelContent {
  readonly id = "debugConsole"
  get title(): string {
    return upper(t("Debug Console"))
  }

  constructor(readonly model: DebugConsoleModel) {}

  badge(): number {
    return 0
  }

  draw(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, focused: boolean): { x: number; y: number } | null {
    const bg = color(theme.panelBg)
    fill(buf, x, y, w, h, bg)
    const room = Math.max(1, w - 2)
    // The rows from the end up, wrapped to the width.
    const rows: ConsoleLine[] = []
    const need = h - 1 + this.model.scroll
    for (let i = this.model.lines.length - 1; i >= 0 && rows.length < need; i--) {
      const line = this.model.lines[i]!
      const wrapped = cut(line.text, room)
      for (let j = wrapped.length - 1; j >= 0; j--) rows.push({ category: line.category, text: wrapped[j]! })
    }
    this.model.scroll = Math.max(0, Math.min(this.model.scroll, rows.length - (h - 1)))
    const shown = rows.slice(this.model.scroll, this.model.scroll + h - 1).reverse()
    const top = y + h - 1 - shown.length
    shown.forEach((row, i) => text(buf, x + 1, top + i, row.text, room, color(categoryColor(row.category)), bg))
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    fill(buf, x, y + h - 1, w, 1, fieldBg)
    buf.drawText(">", x + 1, y + h - 1, color(theme.accent), fieldBg)
    const view = this.model.input.view(Math.max(1, w - 4))
    if (view.text) buf.drawText(view.text, x + 3, y + h - 1, color(theme.bright), fieldBg)
    else if (!focused) text(buf, x + 3, y + h - 1, t("Evaluate an expression in the stopped frame"), w - 4, color(theme.faint), fieldBg)
    return focused ? { x: x + 3 + view.cursor, y: y + h - 1 } : null
  }
}

/** Rows of at most `max` cells; spaces are kept, tabs are 4 spaces. */
function cut(line: string, max: number): string[] {
  const rows: string[] = []
  let row = ""
  for (const ch of line.replace(/\t/g, "    ")) {
    if (width(row + ch) > max) {
      rows.push(row)
      row = ""
    }
    row += ch
  }
  rows.push(row)
  return rows
}
