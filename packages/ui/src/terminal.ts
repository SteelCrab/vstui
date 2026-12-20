// The TERMINAL tab of the panel: the terminals' screens as the server
// sends them, their colors, and the list of terminals.

import type { OptimizedBuffer, Renderable } from "@opentui/core"
import type { TerminalCursor, TerminalModes, TerminalRun, TerminalScreenParams } from "@vstui/protocol"
import { cellFragment, fill, text, width } from "./draw"
import { t, upper } from "./l10n"
import type { PanelAction, PanelContent } from "./panel"
import { ANSI_FIELDS } from "./color-theme"
import { color, theme } from "./theme"

/** Bits of `TerminalRun.style`; the first four are OpenTUI's attributes too. */
const BOLD = 1
const ATTRIBUTES = 0b1111
const INVERSE = 16
/** Marks a 24-bit color in a run. */
const RGB = 0x1000000

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`

/** The color of a palette index: the theme's 16, then xterm's 6x6x6 cube
 * and 24 grays. */
export function paletteColor(index: number): string {
  if (index < 16) return theme[ANSI_FIELDS[index]!]
  if (index < 232) {
    const level = (n: number) => (n === 0 ? 0 : 55 + n * 40)
    const i = index - 16
    return hex((level(Math.floor(i / 36)) << 16) | (level(Math.floor(i / 6) % 6) << 8) | level(i % 6))
  }
  const gray = 8 + (index - 232) * 10
  return hex((gray << 16) | (gray << 8) | gray)
}

function runColor(value: number | undefined, fallback: string, bold: boolean): string {
  if (value === undefined) return fallback
  if (value >= RGB) return hex(value & 0xffffff)
  // VS Code draws bold text of the first 8 colors in their bright colors.
  return paletteColor(bold && value < 8 ? value + 8 : value)
}

/** The colors and OpenTUI attributes a run is drawn with. */
export function runColors(run: TerminalRun): { fg: string; bg: string; attributes: number } {
  const style = run.style ?? 0
  const fg = runColor(run.fg, theme.terminalFg, (style & BOLD) !== 0)
  const bg = runColor(run.bg, theme.terminalBg, false)
  const inverse = (style & INVERSE) !== 0
  return { fg: inverse ? bg : fg, bg: inverse ? fg : bg, attributes: style & ATTRIBUTES }
}

const NO_MODES: TerminalModes = { applicationCursor: false, bracketedPaste: false, mouse: false, mouseSgr: false, alternateScreen: false }

type Cell = { row: number; col: number }

/** A terminal's screen, as the updates built it. */
export class TerminalScreen {
  cols = 0
  lines: TerminalRun[][] = []
  private readonly wrapped: boolean[] = []
  cursor: TerminalCursor = { row: 0, col: 0, visible: false }
  modes: TerminalModes = NO_MODES
  selection?: { start: Cell; end: Cell }

  apply(params: TerminalScreenParams): void {
    // The server sends changed rows. Never copy new output in place of the
    // selected cells, but allow the prompt or cursor to change elsewhere.
    const range = this.selection
    if (range && (this.cols !== params.cols || this.lines.length !== params.rows ||
        this.modes.alternateScreen !== params.modes.alternateScreen ||
        params.lines.some(line => line.row >= range.start.row && line.row <= range.end.row))) {
      this.selection = undefined
    }
    this.cols = params.cols
    this.lines.length = Math.min(this.lines.length, params.rows)
    while (this.lines.length < params.rows) this.lines.push([])
    this.wrapped.length = params.rows
    for (const line of params.lines) {
      if (line.row >= params.rows) continue
      this.lines[line.row] = line.runs
      this.wrapped[line.row] = line.wrapped ?? false
    }
    this.cursor = params.cursor
    this.modes = params.modes
  }

  rowText(row: number): string {
    return (this.lines[row] ?? []).map((r) => r.text).join("")
  }

  selected(row: number) {
    if (!this.selection) return
    const { start, end } = this.selection
    if (row < start.row || row > end.row) return
    return cellFragment(this.rowText(row), row === start.row ? start.col : 0, row === end.row ? end.col : Infinity)
  }

  takeSelection(): string | undefined {
    if (!this.selection) return
    const { start, end } = this.selection
    let text = ""
    for (let row = start.row; row <= end.row; row++) {
      if (row > start.row && !this.wrapped[row - 1]) text += "\n"
      text += this.selected(row)!.value
    }
    this.selection = undefined
    return text || undefined
  }
}

/** A split starts at its top edge. A panel has a row of tabs above the PTY. */
export function bindTerminalSelection(view: Renderable, current: () => TerminalScreen | undefined, headerRows = 0): void {
  let anchor: { screen: TerminalScreen; cell: Cell } | undefined
  view.onMouse = event => {
    if (event.type === "up") {
      anchor = undefined
      return
    }
    if (event.type !== "down" && event.type !== "drag" && event.type !== "drag-end") return
    const screen = current()
    const row = event.y - view.y - headerRows
    const col = event.x - view.x
    if (event.type === "down") {
      anchor = undefined
      if (!screen || event.button !== 0 || row < 0) return
      screen.selection = undefined
      view.requestRender()
      if (screen.modes.mouse && !event.modifiers.shift) return
      if (row < screen.lines.length) anchor = { screen, cell: { row, col } }
      return
    }
    if (!anchor || screen !== anchor.screen) return
    const rows = Math.min(screen.lines.length, view.height - headerRows)
    const cols = Math.min(screen.cols, view.width)
    if (rows <= 0 || cols <= 0) return
    const a = anchor.cell
    const b = {
      row: Math.max(0, Math.min(row, rows - 1)),
      col: row < 0 ? 0 : row >= rows ? cols - 1 : Math.max(0, Math.min(col, cols - 1)),
    }
    const forward = a.row < b.row || (a.row === b.row && a.col <= b.col)
    screen.selection = forward ? { start: a, end: b } : { start: b, end: a }
    view.requestRender()
  }
}

export type TerminalEntry = {
  id: number
  name: string
  /** The name it started with; renaming to nothing gives it back. */
  readonly ownName: string
  screen: TerminalScreen
  /** Runs a command (a task), not a shell: it stays after the command ends. */
  command: boolean
  /** The command ended; any key closes the terminal. */
  exited: boolean
  /** How it ended: none when killed, ended by a signal, or the server is
   * gone. */
  code: number | null
}

/** The open terminals and the one the panel shows. */
export class TerminalModel {
  list: TerminalEntry[] = []
  active = 0

  /** Adds a terminal, active unless `activate` is false. With `replace`,
   * it takes that terminal's place in the list instead. */
  add(id: number, name: string, command: boolean, activate = true, replace?: number): TerminalEntry {
    const entry: TerminalEntry = { id, name, ownName: name, screen: new TerminalScreen(), command, exited: false, code: null }
    this.attach(entry, activate, replace)
    return entry
  }

  /** A workspace group indexes the original PTYs and remembers its own
   * selection while a task, editor or split has focus. */
  attach(entry: TerminalEntry, activate = true, replace?: number): void {
    const at = replace === undefined ? -1 : this.list.findIndex((t) => t.id === replace)
    if (at >= 0) this.list[at] = entry
    else this.list.push(entry)
    if (activate || this.list.length === 1) this.active = at >= 0 ? at : this.list.length - 1
  }

  select(id: number): void {
    const index = this.list.findIndex(t => t.id === id)
    if (index >= 0) this.active = index
  }

  remove(id: number): void {
    const index = this.list.findIndex((t) => t.id === id)
    if (index < 0) return
    this.list.splice(index, 1)
    if (index < this.active || this.active >= this.list.length) this.active = Math.max(0, this.active - 1)
  }

  find(id: number): TerminalEntry | undefined {
    return this.list.find((t) => t.id === id)
  }

  current(): TerminalEntry | undefined {
    return this.list[this.active]
  }

  /** Activates the next (1) or previous (-1) terminal, wrapping around. */
  next(delta: number): void {
    const n = this.list.length
    if (n > 0) this.active = (this.active + delta + n) % n
  }

  labels(): string[] {
    return this.list.map((t, i) => `${i + 1}: ${t.name}`)
  }

  actions(): PanelAction[] {
    return this.labels().map((label, i) => ({ id: String(this.list[i]!.id), label, active: i === this.active }))
  }
}

export type TerminalContentEvents = {
  /** The content area has a new size in cells. */
  resize: (cols: number, rows: number) => void
}

export class TerminalContent implements PanelContent {
  readonly id = "terminal"
  get title(): string {
    return upper(t("Terminal"))
  }
  private reported = { cols: 0, rows: 0 }
  private needsResize = false

  constructor(
    private readonly model: TerminalModel,
    private readonly events: TerminalContentEvents,
  ) {}

  badge(): number {
    return 0
  }

  /** The terminals, when there are several (VS Code's terminal list). */
  actions(): PanelAction[] {
    return this.model.list.length < 2 ? [] : this.model.actions()
  }

  /** The cells the content had when last drawn. */
  size(): { cols: number; rows: number } {
    return this.reported
  }

  /** A released split may have changed a session's size while this panel was hidden. */
  invalidateSize(): void {
    this.needsResize = true
  }

  draw(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, focused: boolean): { x: number; y: number } | null {
    if (this.needsResize || w !== this.reported.cols || h !== this.reported.rows) {
      this.needsResize = false
      this.reported = { cols: w, rows: h }
      queueMicrotask(() => this.events.resize(w, h))
    }
    const entry = this.model.current()
    if (entry) return drawTerminalScreen(buf, entry.screen, x, y, w, h, focused)
    const bg = color(theme.terminalBg)
    fill(buf, x, y, w, h, bg)
    text(buf, x + 2, y, t("Ctrl+Shift+` opens a terminal."), w - 3, color(theme.dim), bg)
    return null
  }
}

/** Both the panel and a split paint a session without changing the selected PTY. */
export function drawTerminalScreen(buf: OptimizedBuffer, screen: TerminalScreen, x: number, y: number, w: number, h: number, focused: boolean) {
  const bg = color(theme.terminalBg)
  fill(buf, x, y, w, h, bg)
  const { lines, cursor } = screen
  for (let row = 0; row < Math.min(h, lines.length); row++) {
    drawRow(buf, x, y + row, w, lines[row]!)
    const selected = screen.selected(row)
    if (selected?.value && selected.left + width(selected.value) <= w) {
      buf.drawText(selected.value, x + selected.left, y + row, color(theme.selectionFg || theme.terminalFg), color(theme.selection))
    }
  }
  if (!cursor.visible || cursor.row >= h || cursor.col >= w) return null
  if (focused) return { x: x + cursor.col, y: y + cursor.row }
  const under = charAt(lines[cursor.row] ?? [], cursor.col)
  buf.drawText(cursor.col + width(under) <= w ? under : " ", x + cursor.col, y + cursor.row, bg, color(theme.terminalCursor))
  return null
}

/** Draws a row's runs, cut at `w` cells. */
function drawRow(buf: OptimizedBuffer, x: number, y: number, w: number, runs: TerminalRun[]): void {
  let col = 0
  for (const run of runs) {
    if (col >= w) return
    const c = runColors(run)
    let shown = run.text
    if (col + width(shown) > w) {
      shown = ""
      for (const ch of run.text) {
        if (col + width(shown + ch) > w) break
        shown += ch
      }
    }
    buf.drawText(shown, x + col, y, color(c.fg), color(c.bg), c.attributes)
    col += width(shown)
  }
}

/** The char in a cell of a row; a space when there is none. */
function charAt(runs: TerminalRun[], col: number): string {
  let at = 0
  for (const run of runs) {
    for (const ch of run.text) {
      const w = width(ch)
      if (col < at + w) return ch
      at += w
    }
  }
  return " "
}
