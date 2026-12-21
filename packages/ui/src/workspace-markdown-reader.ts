// How the workspace reader paints a Markdown document: headings, checklists,
// code and the side panel with task progress and the outline.
import type { SKRSContext2D } from "@napi-rs/canvas"
import { TextAttributes, type OptimizedBuffer, type RGBA } from "@opentui/core"
import { accentColor } from "./chat-appearance"
import { fill, fit, text, width } from "./draw"
import { t } from "./l10n"
import { cutToCells, type PreviewDoc, type PreviewLine, type TaskInfo } from "./markdown-render"
import { hoverFill } from "./scm-view"
import { color, currentTheme, styleAttributes, styleColor, theme } from "./theme"
import { fitGraphicText, popupFont, roundedBox } from "./workspace-graphic"

export type ReaderColors = {
  fg: RGBA; bg: RGBA; accent: RGBA; onAccent: RGBA; dim: RGBA; code: RGBA; codeInk: RGBA; quote: RGBA; hover: RGBA
  hex: { fg: string; bg: string; accent: string; dim: string; code: string; quote: string }
}

/** Workspace colors, with the chat's accent for links, bullets and checklists. */
export function readerColors(accent?: string): ReaderColors {
  const palette = currentTheme().workspace
  const hex = {
    fg: palette["chat.foreground"] ?? theme.fg,
    bg: palette["chat.background"] ?? theme.bg,
    accent: accentColor(accent ?? currentTheme().appearance.accent ?? palette.accent ?? "coral"),
    dim: palette["chat.context"] ?? theme.dim,
    code: palette["composer.background"] ?? theme.textCodeBlockBg,
    quote: palette["sidebar.background"] ?? theme.textBlockQuoteBg,
  }
  const fg = color(hex.fg)
  const bg = color(hex.bg)
  return {
    fg, bg, hex, accent: color(hex.accent), onAccent: bg, dim: color(hex.dim),
    code: color(hex.code),
    codeInk: color(palette["composer.foreground"] ?? theme.fg),
    quote: color(hex.quote),
    hover: hoverFill(bg, fg),
  }
}

export type Progress = { done: number; total: number }

export function progress(tasks: TaskInfo[]): Progress {
  return { done: tasks.filter(task => task.done).length, total: tasks.length }
}

/** The tasks under a heading, including its subsections. */
export function sectionProgress(doc: PreviewDoc, index: number): Progress {
  const heading = doc.headings[index]
  if (!heading) return { done: 0, total: 0 }
  const next = doc.headings.slice(index + 1).find(h => h.level <= heading.level)
  return progress(doc.tasks.filter(task => task.row >= heading.row && (!next || task.row < next.row)))
}

/** The heading whose section shows at the top of the view. */
export function currentHeading(doc: PreviewDoc, scroll: number): number {
  return Math.max(0, doc.headings.findLastIndex(h => h.row <= scroll + 1))
}

export function progressLabel({ done, total }: Progress): string {
  return `${done}/${total}`
}

/** Heading text is bold in the text color, H4 and below dimmer. Links,
 * bullets and quote bars take the accent. An H1 rule is heavier than an H2 rule. */
export function paintReaderLine(buf: OptimizedBuffer, x: number, y: number, columns: number, line: PreviewLine,
  c: ReaderColors, level = 0, rule = 0): void {
  for (const f of line.fills) fill(buf, x + f.from, y, Math.min(columns, f.to) - f.from, 1, f.role === "quote" ? c.quote : c.code)
  let col = 0
  for (const part of line.segments) {
    if (col >= columns) break
    let fg = c.fg
    let bg = c.bg
    let attrs = part.attrs
    let value = part.text
    for (const f of line.fills) {
      if (col >= f.from && col < f.to) bg = f.role === "quote" ? c.quote : c.code
    }
    switch (part.role) {
      case "heading": attrs |= TextAttributes.BOLD; fg = level >= 4 ? c.dim : c.fg; break
      case "bullet":
      case "quoteBar": fg = c.accent; break
      case "code": bg = c.code; break
      case "codeBlock":
        fg = part.syntax ? styleColor(part.syntax) : c.codeInk
        if (part.syntax) attrs |= styleAttributes(part.syntax)
        break
      case "math": attrs |= TextAttributes.ITALIC; break
      case "separator":
        fg = c.dim
        if (rule === 1) value = value.replaceAll("─", "━")
        break
      case "image":
      case "dim":
      case "border": fg = c.dim; break
    }
    if (part.link !== undefined) {
      fg = c.accent
      attrs |= TextAttributes.UNDERLINE
    }
    const cells = width(value)
    const shown = cells > columns - col ? cutToCells(value, columns - col) : value
    if (shown) buf.drawText(shown, x + col, y, fg, bg, attrs)
    col += cells
  }
}

/** A checklist box in the three cells of `[x]`, for terminals without
 * graphics: a check in the accent when done; a dim check under the pointer. */
export function paintTaskBox(buf: OptimizedBuffer, x: number, y: number, done: boolean, c: ReaderColors, bg: RGBA, hovered = false): void {
  buf.drawText("[", x, y, c.dim, bg)
  buf.drawText(done || hovered ? "✓" : " ", x + 1, y, done ? c.accent : c.dim, bg, TextAttributes.BOLD)
  buf.drawText("]", x + 2, y, c.dim, bg)
}

/** The same box drawn on a 27 by 18 canvas: a rounded square, filled with a
 * check when done, its outline in the accent under the pointer. */
export function drawTaskBox(ctx: SKRSContext2D, done: boolean, c: ReaderColors, hovered: boolean): void {
  const [x, y, size] = [7, 2.5, 13]
  if (done) roundedBox(ctx, x, y, size, size, 3.5, c.hex.accent)
  else {
    ctx.strokeStyle = hovered ? c.hex.accent : c.hex.dim
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.roundRect(x + 0.7, y + 0.7, size - 1.4, size - 1.4, 3)
    ctx.stroke()
  }
  if (!done && !hovered) return
  ctx.strokeStyle = done ? c.hex.bg : c.hex.accent
  ctx.lineWidth = 2
  ctx.lineCap = ctx.lineJoin = "round"
  ctx.beginPath()
  ctx.moveTo(x + 3.2, y + 6.8)
  ctx.lineTo(x + 5.6, y + 9.2)
  ctx.lineTo(x + 9.8, y + 4.2)
  ctx.stroke()
}

/** The language of a fenced block, at the right of its first row when the code leaves room. */
export function paintLanguage(buf: OptimizedBuffer, x: number, y: number, line: PreviewLine, language: string, c: ReaderColors): void {
  const block = line.fills.find(f => f.role === "codeBlock")
  const label = fit(language.toLowerCase(), 16)
  if (!block || !label) return
  const used = width(line.segments.map(s => s.text).join("").trimEnd())
  const at = block.to - width(label) - 1
  if (at > used + 1) buf.drawText(label, x + at, y, c.dim, c.code)
}

export type PanelRow = { heading: number }

/** The panel's titles and progress bar, drawn as one picture on terminals with graphics. */
export type PanelHeader = { tasks?: Progress; outline: number | undefined; rows: number }

export function drawPanelHeader(ctx: SKRSContext2D, w: number, header: PanelHeader, c: ReaderColors): void {
  const label = (title: string, row: number) => {
    ctx.font = popupFont("label", true)
    ctx.fillStyle = c.hex.fg
    ctx.fillText(fitGraphicText(ctx, title, w - 100), 0, row * 18 + 9)
  }
  if (header.tasks) {
    const { done, total } = header.tasks
    label(t("Tasks"), 0)
    const count = `${progressLabel(header.tasks)}  ·  ${Math.round(100 * done / total)}%`
    ctx.font = popupFont("detail", done === total)
    ctx.fillStyle = done === total ? c.hex.accent : c.hex.dim
    ctx.fillText(count, w - ctx.measureText(count).width, 9)
    roundedBox(ctx, 0, 24, w, 6, 3, c.hex.code)
    if (done) roundedBox(ctx, 0, 24, Math.max(6, w * done / total), 6, 3, c.hex.accent)
  }
  if (header.outline !== undefined) label(t("Outline"), header.outline)
}

/** The side panel: the checklist progress, then the outline with the
 * current section marked and each section's tasks. Returns what each row shows. */
export function drawReaderPanel(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, doc: PreviewDoc,
  current: number, c: ReaderColors, opts: { selected?: number; hover?: number; top: number; graphic?: boolean }):
  { rows: (PanelRow | null)[]; top: number; header: PanelHeader } {
  const rows: (PanelRow | null)[] = []
  const header: PanelHeader = { outline: undefined, rows: 0 }
  const line = () => y + rows.length
  if (doc.tasks.length) {
    const p = header.tasks = progress(doc.tasks)
    if (!opts.graphic) {
      const count = `${progressLabel(p)}  ${Math.round(100 * p.done / p.total)}%`
      text(buf, x, line(), t("Tasks"), w - width(count) - 1, c.fg, c.bg, true)
      text(buf, x + w - width(count), line(), count, w, p.done === p.total ? c.accent : c.dim, c.bg)
    }
    rows.push(null)
    if (!opts.graphic) {
      const filled = Math.round(w * p.done / p.total)
      buf.drawText("━".repeat(filled), x, line(), c.accent, c.bg)
      buf.drawText("━".repeat(w - filled), x + filled, line(), c.code, c.bg)
    }
    rows.push(null)
    if (doc.headings.length) rows.push(null)
  }
  header.rows = rows.length
  if (!doc.headings.length || rows.length + 2 > h) return { rows, top: 0, header }
  header.outline = rows.length
  header.rows = rows.length + 1
  if (!opts.graphic) text(buf, x, line(), t("Outline"), w, c.fg, c.bg, true)
  rows.push(null)
  const room = h - rows.length
  const focus = opts.selected ?? current
  const count = doc.headings.length
  const top = Math.max(0, Math.min(opts.top, focus, count - room), focus - room + 1)
  for (let i = top; i < Math.min(count, top + room); i++) {
    const heading = doc.headings[i]!
    const row = line()
    const active = i === current
    const surface = i === opts.selected ? c.code : i === opts.hover ? c.hover : c.bg
    fill(buf, x - 1, row, w + 1, 1, surface)
    if (active) buf.drawText("▎", x - 1, row, c.accent, surface)
    const tasks = sectionProgress(doc, i)
    const badge = !tasks.total ? "" : tasks.done === tasks.total ? "✓" : progressLabel(tasks)
    const indent = Math.min(6, 2 * (Math.min(heading.level, 4) - 1)) + 1
    const ink = active ? c.accent : heading.level >= 3 ? c.dim : c.fg
    text(buf, x + indent, row, heading.text, w - indent - (badge ? width(badge) + 1 : 0), ink, surface, active || heading.level === 1)
    if (badge) text(buf, x + w - width(badge), row, badge, w, tasks.done === tasks.total ? c.accent : c.dim, surface)
    rows.push({ heading: i })
  }
  return { rows, top, header }
}
