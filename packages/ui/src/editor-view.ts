// Draws one buffer: line numbers, highlighted text, selections and cursors.

import { Renderable, type MouseEvent, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { BufferState, CellRange, HighlightKind, LineChange, ProblemMark, ProblemSeverity, RenderLine } from "@vstui/protocol"
import { breakpointColor, breakpointGlyph } from "./debug-view"
import type { EditorDebug } from "./debug-ui"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { color, styleAttributes, styleColor, theme } from "./theme"

export type EditorEvents = {
  click: (row: number, col: number, extend: boolean) => void
  scroll: (lines: number) => void
  /** The text area changed size, in cells. */
  resize: (width: number, height: number) => void
  /** The mouse moved to a cell of the text area, or (`null`) off it. */
  hover?: (cell: { row: number; col: number } | null) => void
  /** Ctrl+click on a cell: go to the definition there. */
  definition?: (row: number, col: number) => void
  /** A click in the gutter's first column (VS Code's glyph margin): toggle a breakpoint at a row. */
  gutter?: (row: number) => void
  /** A click on the fold marker of a line (1-based, as `RenderLine.number`). */
  fold?: (line: number) => void
  /** A click on the light bulb: the code action menu opens. */
  lightBulb?: () => void
}

/** The light bulb in the glyph margin (VS Code's codicons `lightbulb` and
 * `lightbulb-autofix`). Without a Nerd Font, "✱": one cell wide, where the
 * emoji bulb takes two and would cover the line number. */
export const LIGHT_BULB = { nerd: "\u{ea61}", nerdAutoFix: "\u{eb13}", unicode: "✱", unicodeAutoFix: "✱" }

/** Where the light bulb shows: the row of the cursor's line, and whether
 * a preferred fix is there (VS Code's auto-fix bulb). */
export type LightBulb = { row: number; autoFix: boolean }

/** `editor.showFoldingControls`. */
export type FoldingControls = "always" | "never" | "mouseover"

/** VS Code's folding icons: the range is open (⌄) or folded (›). */
export const FOLD_EXPANDED = "⌄"
export const FOLD_COLLAPSED = "›"
/** Drawn after the text of a folded line, as VS Code's "⋯". */
export const FOLDED_TEXT = "…"

/** OpenTUI's text attribute for an underline. */
const UNDERLINE = 8
const SEVERITY_ORDER: ProblemSeverity[] = ["error", "warning", "info", "hint"]
/** Colors of a problem: its gutter dot and the tint under its text, from
 * the color theme that applies now. */
function markColors(severity: ProblemSeverity): { dot: string; bg: string | null } {
  switch (severity) {
    case "error":
      return { dot: theme.editorError, bg: theme.errorBg }
    case "warning":
      return { dot: theme.editorWarning, bg: theme.warningBg }
    case "info":
      return { dot: theme.editorInfo, bg: theme.infoBg }
    case "hint":
      return { dot: theme.dim, bg: null }
  }
}

/** The empty editor's lines: the name, then keys and what they do. */
function welcome(): string[] {
  const keys: [string, string][] = [
    ["Ctrl+P", t("Go to file")],
    ["Ctrl+L", t("Chat")],
    ["Ctrl+G", t("Git")],
    ["Ctrl+Shift+P", t("Commands")],
    ["Ctrl+E", t("Explorer / editor")],
    ["Ctrl+B", t("Show or hide sidebar")],
    ["Ctrl+S", t("Save")],
    ["Ctrl+F", t("Find")],
    ["Ctrl+W", t("Close tab")],
    ["Ctrl+Q", t("Quit")],
  ]
  return ["vstui", "", ...keys.map(([key, label]) => `${key.padEnd(9)}${label}`)]
}

/** Gutter marks of lines that differ from the staged file (VS Code). */
const CHANGE_MARKS: Record<LineChange, { glyph: string; color: "gutterAdded" | "gutterModified" | "gutterRemoved" }> = {
  added: { glyph: "▎", color: "gutterAdded" },
  modified: { glyph: "▎", color: "gutterModified" },
  removedBelow: { glyph: "▁", color: "gutterRemoved" },
  removedAbove: { glyph: "▔", color: "gutterRemoved" },
}

export class EditorView extends Renderable {
  state: BufferState | null = null
  hasFocus = true
  /** Breakpoints and the stopped line of the shown file. */
  debug: EditorDebug | null = null
  private reported = { width: -1, height: -1 }
  /** The cell the mouse is on, for `hover`. */
  private hovered: { row: number; col: number } | null = null
  /** The mouse is over the gutter: "mouseover" fold markers show. */
  private overGutter = false
  /** The light bulb of the cursor's line, if it has code actions. */
  lightBulb: LightBulb | null = null
  /** Draw the light bulb as a Nerd Font codicon. */
  nerdIcons = true

  constructor(
    ctx: RenderContext,
    private readonly events: EditorEvents,
  ) {
    super(ctx, { flexGrow: 1, width: "100%" })
    this.onMouseDown = (e) => {
      // The glyph margin: the light bulb opens the code actions, elsewhere a click toggles a breakpoint.
      if (e.button === 0 && e.x === this.x && this.state && this.bulbAt(e.y - this.y)) return this.events.lightBulb?.()
      if (e.button === 0 && e.x === this.x && this.state && this.events.gutter) return this.events.gutter(e.y - this.y)
      const line = this.foldColumn() && e.x - this.x === this.gutter() - 1 ? this.state?.frame.lines[e.y - this.y] : undefined
      if (e.button === 0 && line?.fold && this.events.fold) return this.events.fold(line.number)
      this.mouse(e, e.modifiers.shift)
      if (e.button === 0 && e.modifiers.ctrl && this.state) {
        const col = e.x - this.x - this.gutter()
        if (col >= 0) this.events.definition?.(e.y - this.y, col)
      }
    }
    this.onMouseDrag = (e) => this.mouse(e, true)
    this.onMouseMove = (e) => {
      const col = e.x - this.x - this.gutter()
      this.hoverGutter(col < 0)
      const cell = this.state && col >= 0 ? { row: e.y - this.y, col } : null
      if (cell?.row === this.hovered?.row && cell?.col === this.hovered?.col) return
      this.hovered = cell
      this.events.hover?.(cell)
    }
    this.onMouseScroll = (e) => {
      const dir = e.scroll?.direction
      if (dir === "up" || dir === "down") this.events.scroll(dir === "up" ? -3 : 3)
    }
    this.onMouseOut = () => this.hoverGutter(false)
  }

  /** Draw line numbers (`editor.lineNumbers`). */
  lineNumbers = true
  /** Draw gutter change marks (`scm.diffDecorations`). */
  changeMarks = true
  /** `editor.folding`. */
  folding = true
  /** `editor.showFoldingControls`. */
  foldingControls: FoldingControls = "mouseover"

  /** Whether the light bulb shows at a row: a breakpoint or the stopped
   * line takes the glyph margin over it, as in VS Code. */
  bulbAt(row: number): boolean {
    if (this.lightBulb?.row !== row) return false
    const number = this.state?.frame.lines[row]?.number
    if (number === undefined) return false
    return !this.debug?.breakpoints.get(number) && this.debug?.stopped?.line !== number
  }

  private hoverGutter(over: boolean): void {
    if (over === this.overGutter) return
    this.overGutter = over
    if (this.foldingControls === "mouseover") this.requestRender()
  }

  /** The gutter has a column for fold markers. */
  foldColumn(): boolean {
    return this.folding && this.foldingControls !== "never"
  }

  /** Width of the gutter: a margin, the line numbers, the change mark and
   * the fold marker, as VS Code's. */
  gutter(): number {
    const fold = this.foldColumn() ? 1 : 0
    if (!this.lineNumbers) return 2 + fold
    const digits = String(this.state?.frame.lineCount ?? 1).length
    return Math.max(3, digits) + 2 + fold
  }

  textArea(): { width: number; height: number } {
    return { width: Math.max(1, this.width - this.gutter()), height: Math.max(1, this.height) }
  }

  private mouse(e: MouseEvent, extend: boolean): void {
    if (e.button !== 0 || !this.state) return
    const col = e.x - this.x - this.gutter()
    const row = e.y - this.y
    this.events.click(row, Math.max(0, col), extend)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const area = this.textArea()
    if (area.width !== this.reported.width || area.height !== this.reported.height) {
      this.reported = area
      queueMicrotask(() => this.events.resize(area.width, area.height))
    }

    fill(buf, this.x, this.y, this.width, this.height, color(theme.bg))
    const state = this.state
    if (!state) {
      this.drawWelcome(buf)
      this._ctx.setCursorPosition(0, 0, false)
      return
    }

    const g = this.gutter()
    const primary = state.frame.cursors.find((c) => c.primary)
    state.frame.lines.forEach((line, row) => {
      if (row >= this.height) return
      const y = this.y + row
      const current = primary?.row === row
      const stopped = this.debug?.stopped?.line === line.number ? this.debug.stopped : null
      const rowBg = color(stopped ? (stopped.top ? theme.stackFrameBg : theme.focusedFrameBg) : current ? theme.currentLine : theme.bg)
      fill(buf, this.x, y, this.width, 1, rowBg)
      const fold = this.foldColumn() ? 1 : 0
      if (this.lineNumbers) {
        const number = String(line.number).padStart(g - 2 - fold)
        buf.drawText(number, this.x + 1, y, color(current ? theme.lineNumberActive : theme.lineNumber), rowBg)
      }
      const mark = line.change && this.changeMarks ? CHANGE_MARKS[line.change] : null
      if (mark) buf.drawText(mark.glyph, this.x + g - 1 - fold, y, color(theme[mark.color]), rowBg)
      // "mouseover": a folded range's marker always shows, an open one's with the mouse on the gutter.
      const shown = line.fold === "collapsed" || this.foldingControls === "always" || this.overGutter
      if (fold && line.fold && shown) {
        buf.drawText(line.fold === "collapsed" ? FOLD_COLLAPSED : FOLD_EXPANDED, this.x + g - 1, y, color(theme.foldControl), rowBg)
      }
      const worst = SEVERITY_ORDER.find((sev) => line.marks?.some((m) => m.severity === sev))
      if (worst && worst !== "hint") buf.drawText("●", this.x, y, color(markColors(worst).dot), rowBg)
      // The light bulb takes the glyph margin over a problem's dot.
      if (this.bulbAt(row)) {
        const auto = this.lightBulb!.autoFix
        const glyph = this.nerdIcons ? (auto ? LIGHT_BULB.nerdAutoFix : LIGHT_BULB.nerd) : auto ? LIGHT_BULB.unicodeAutoFix : LIGHT_BULB.unicode
        buf.drawText(glyph, this.x, y, color(auto ? theme.lightBulbAutoFix : theme.lightBulb), rowBg)
      }
      // Breakpoints and the stopped line take the first column over problems, as VS Code's glyph margin.
      const bp = this.debug?.breakpoints.get(line.number)
      if (bp) buf.drawText(breakpointGlyph(bp.log, bp.condition), this.x, y, color(breakpointColor(bp, this.debug!.debugging)), rowBg)
      if (stopped) buf.drawText("→", this.x, y, color(stopped.top ? theme.stackFrame : theme.stackFrameOther), rowBg)
      const end = this.drawLine(buf, this.x + g, y, line, rowBg, area.width)
      if (line.fold === "collapsed" && end + 2 <= area.width) buf.drawText(FOLDED_TEXT, this.x + g + end + 1, y, color(theme.foldPlaceholder), rowBg)
    })

    for (const c of state.frame.cursors) {
      if (c.primary || c.row >= this.height || c.col >= area.width) continue
      const ch = charAt(state.frame.lines[c.row], c.col)
      buf.drawText(ch, this.x + g + c.col, this.y + c.row, color(theme.bg), color(theme.cursor))
    }

    if (primary && this.hasFocus && primary.col < area.width) {
      this._ctx.setCursorPosition(this.x + g + primary.col + 1, this.y + primary.row + 1, true)
    } else {
      this._ctx.setCursorPosition(0, 0, false)
    }
  }

  /** Draws text in runs of equal colors; returns the cells it took. */
  private drawLine(buf: OptimizedBuffer, x: number, y: number, line: RenderLine, rowBg: RGBA, maxCells: number): number {
    const selected = color(theme.selection)
    const match = color(theme.findMatch)
    const highlights = line.highlights ?? []
    const highlightBg: Record<HighlightKind, RGBA> = {
      text: color(theme.wordHighlightTextBg),
      read: color(theme.wordHighlightBg),
      write: color(theme.wordHighlightStrongBg),
    }
    for (const h of highlights) fill(buf, x + h.start, y, Math.min(h.end, maxCells) - h.start, 1, highlightBg[h.kind])
    for (const m of line.matches) fill(buf, x + m.start, y, Math.min(m.end, maxCells) - m.start, 1, match)
    for (const s of line.selections) fill(buf, x + s.start, y, Math.min(s.end, maxCells) - s.start, 1, selected)
    const spanAt = (col: number) => line.spans.find((s) => s.start <= col && col < s.end)
    const covers = (ranges: CellRange[], col: number) => ranges.some((r) => r.start <= col && col < r.end)
    // A theme may give selected text a color of its own (high contrast).
    const selectedFg = theme.selectionFg ? color(theme.selectionFg) : null
    const fgAt = (col: number) => {
      if (selectedFg && covers(line.selections, col)) return selectedFg
      const span = spanAt(col)
      return span ? styleColor(span.style) : color(theme.fg)
    }
    const attrAt = (col: number) => {
      const span = spanAt(col)
      return (span ? styleAttributes(span.style) : 0) | (markAt(col) ? UNDERLINE : 0)
    }
    const marks = line.marks ?? []
    const markAt = (col: number) => worstMark(marks, col)
    const bgAt = (col: number) => {
      if (covers(line.selections, col)) return selected
      if (covers(line.matches, col)) return match
      const highlight = highlights.find((h) => h.start <= col && col < h.end)
      if (highlight) return highlightBg[highlight.kind]
      const mark = markAt(col)
      const tint = mark && markColors(mark.severity).bg
      return tint ? color(tint) : rowBg
    }

    let run = ""
    let runCol = 0
    let runFg: RGBA | null = null
    let runBg: RGBA | null = null
    let runAttr = 0
    const flush = () => {
      if (run && runFg && runBg) buf.drawText(run, x + runCol, y, runFg, runBg, runAttr)
      run = ""
    }
    let col = 0
    const draw = (ch: string, fg: RGBA) => {
      const bg = bgAt(col)
      const attr = attrAt(col)
      if (fg !== runFg || bg !== runBg || attr !== runAttr) {
        flush()
        runCol = col
        runFg = fg
        runBg = bg
        runAttr = attr
      }
      run += ch
      col += width(ch)
    }
    for (const ch of line.text) {
      if (col >= maxCells) break
      draw(ch, fgAt(col))
    }
    // A problem past the end of the text, such as a missing semicolon,
    // marks the cells after it.
    const end = Math.min(maxCells, Math.max(0, ...marks.map((m) => m.end)))
    while (col < end) draw(" ", color(theme.fg))
    flush()
    return col
  }

  private drawWelcome(buf: OptimizedBuffer): void {
    const lines = welcome()
    const top = this.y + Math.max(0, Math.floor((this.height - lines.length) / 2))
    const x = this.x + Math.max(0, Math.floor((this.width - Math.max(30, ...lines.map(width))) / 2))
    lines.forEach((line, i) => {
      const fg = color(i === 0 ? theme.accent : theme.dim)
      text(buf, x, top + i, line, this.x + this.width - x, fg, color(theme.bg), i === 0)
    })
  }
}

/** The most severe problem at a cell. */
function worstMark(marks: ProblemMark[], col: number): ProblemMark | undefined {
  let worst: ProblemMark | undefined
  for (const m of marks) {
    if (m.start <= col && col < m.end && (!worst || SEVERITY_ORDER.indexOf(m.severity) < SEVERITY_ORDER.indexOf(worst.severity))) worst = m
  }
  return worst
}

/** The char drawn at a cell, or a space past the end of the line. */
function charAt(line: RenderLine | undefined, cell: number): string {
  let col = 0
  for (const ch of line?.text ?? "") {
    if (col === cell) return ch
    col += width(ch)
    if (col > cell) return " "
  }
  return " "
}
