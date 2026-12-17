// The PROBLEMS tab of the panel: every file's problems, grouped by file,
// with a text filter.

import type { OptimizedBuffer } from "@opentui/core"
import type { Problem, ProblemSeverity } from "@vstui/protocol"
import { basename, dirname, relative } from "node:path"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { LineInput } from "./line-input"
import type { PanelContent } from "./panel"
import { color, rowFg, theme } from "./theme"

export type ProblemCounts = { errors: number; warnings: number; infos: number }
export type ProblemRow =
  | { kind: "file"; path: string; name: string; folder: string; count: number }
  | { kind: "problem"; path: string; problem: Problem }
export type ProblemsIntent = "open" | "close"

export const SEVERITY_ICONS: Record<ProblemSeverity, string> = { error: "⊗", warning: "⚠", info: "ⓘ", hint: "ⓘ" }
/** The color of a severity's icon, from the current theme. */
export function severityColor(severity: ProblemSeverity): string {
  if (severity === "error") return theme.editorError
  if (severity === "warning") return theme.editorWarning
  if (severity === "info") return theme.editorInfo
  return theme.dim
}

/** The status bar item: `⊗ 2 ⚠ 1`, and infos when there are any. */
export function statusProblems(c: ProblemCounts): string {
  return `⊗ ${c.errors} ⚠ ${c.warnings}${c.infos > 0 ? ` ⓘ ${c.infos}` : ""}`
}

export class ProblemsModel {
  /** Problems by file, then by who reported them (a language server, or
   * later another source such as an extension). */
  private files = new Map<string, Map<string, Problem[]>>()
  readonly filter = new LineInput()
  /** Index into `rows()`; always a problem row when there is one. */
  selected = 0
  /** The rows, and the filter they were made with. */
  private cache: { filter: string; rows: ProblemRow[] } | null = null

  constructor(private readonly root: string) {}

  set(path: string, problems: Problem[], source = "language"): void {
    const bySource = this.files.get(path) ?? new Map<string, Problem[]>()
    if (problems.length > 0) bySource.set(source, problems)
    else bySource.delete(source)
    if (bySource.size > 0) this.files.set(path, bySource)
    else this.files.delete(path)
    this.changed()
  }

  counts(): ProblemCounts {
    const c = { errors: 0, warnings: 0, infos: 0 }
    for (const bySource of this.files.values()) {
      for (const p of [...bySource.values()].flat()) {
        // Hints are not counted, as in VS Code.
        if (p.severity === "error") c.errors++
        else if (p.severity === "warning") c.warnings++
        else if (p.severity === "info") c.infos++
      }
    }
    return c
  }

  rows(): ProblemRow[] {
    if (this.cache?.filter === this.filter.text) return this.cache.rows
    const needle = this.filter.text.trim().toLowerCase()
    const rows: ProblemRow[] = []
    for (const path of [...this.files.keys()].sort()) {
      const shown = relative(this.root, path) || path
      const fileMatches = needle !== "" && shown.toLowerCase().includes(needle)
      const problems = [...this.files.get(path)!.values()]
        .flat()
        .filter((p) => !needle || fileMatches || [p.message, p.source ?? "", p.code ?? ""].some((s) => s.toLowerCase().includes(needle)))
      if (problems.length === 0) continue
      const folder = dirname(shown)
      rows.push({ kind: "file", path, name: basename(path), folder: folder === "." ? "" : folder, count: problems.length })
      for (const problem of problems) rows.push({ kind: "problem", path, problem })
    }
    this.cache = { filter: this.filter.text, rows }
    return rows
  }

  current(): { path: string; problem: Problem } | null {
    const row = this.rows()[this.selected]
    return row?.kind === "problem" ? { path: row.path, problem: row.problem } : null
  }

  key(k: KeyInput): ProblemsIntent | null {
    switch (k.name) {
      case "escape":
        return "close"
      case "return":
      case "enter":
        return this.current() ? "open" : null
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        return this.move(-PROBLEM_PAGE)
      case "pagedown":
        return this.move(PROBLEM_PAGE)
    }
    const before = this.filter.text
    this.filter.key(k)
    if (this.filter.text !== before) this.move(0)
    return null
  }

  /** Moves over problem rows, skipping file rows. */
  move(delta: number): null {
    const rows = this.rows()
    const problems = rows.flatMap((r, i) => (r.kind === "problem" ? [i] : []))
    if (problems.length === 0) return null
    const at = problems.findIndex((i) => i >= this.selected)
    const from = at < 0 ? problems.length - 1 : at
    this.selected = problems[Math.max(0, Math.min(problems.length - 1, from + delta))]!
    return null
  }

  /** Selects a row; a file row selects its first problem. */
  select(row: number): void {
    this.selected = row
    this.move(0)
  }

  private changed(): void {
    this.cache = null
    this.move(0)
  }
}

const PROBLEM_PAGE = 8

/** Draws the problems in the panel: a filter line, then the rows. */
export class ProblemsContent implements PanelContent {
  readonly id = "problems"
  get title(): string {
    return upper(t("Problems"))
  }
  private scrollTop = 0

  constructor(private readonly model: ProblemsModel) {}

  badge(): number {
    const c = this.model.counts()
    return c.errors + c.warnings + c.infos
  }

  draw(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, focused: boolean): { x: number; y: number } | null {
    const bg = color(theme.panelBg)
    fill(buf, x, y, w, h, bg)
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    const fieldWidth = Math.min(40, w - 2)
    fill(buf, x + 1, y, fieldWidth, 1, fieldBg)
    const view = this.model.filter.view(fieldWidth - 2)
    if (view.text) buf.drawText(view.text, x + 2, y, color(theme.bright), fieldBg)
    else text(buf, x + 2, y, t("Filter (e.g. text)"), fieldWidth - 2, color(theme.faint), fieldBg)
    const rows = this.model.rows()
    const visible = h - 1
    if (rows.length === 0) {
      const empty = this.model.filter.text ? t("No problems match the filter.") : t("No problems have been detected in the workspace.")
      text(buf, x + 2, y + 1, empty, w - 3, color(theme.dim), bg)
      return focused ? { x: x + 2 + view.cursor, y } : null
    }
    const selected = this.model.selected
    if (selected < this.scrollTop) this.scrollTop = Math.max(0, selected - 1)
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, rows.length - visible))
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const rowY = y + 1 + i
      const rowBg = color(index === selected ? (focused ? theme.treeSelectedFocused : theme.treeSelected) : theme.panelBg)
      const ink = (hex: string) => rowFg(focused && index === selected, hex)
      fill(buf, x, rowY, w, 1, rowBg)
      if (row.kind === "file") {
        let at = x + 1
        at += text(buf, at, rowY, `▾ ${row.name}`, w - 2, ink(theme.bright), rowBg)
        if (row.folder) at += 1 + text(buf, at + 1, rowY, row.folder, x + w - at - 6, ink(theme.dim), rowBg)
        const count = ` ${row.count} `
        buf.drawText(count, Math.min(at + 1, x + w - width(count)), rowY, color(theme.countBadgeFg), color(theme.countBadgeBg))
        continue
      }
      const p = row.problem
      buf.drawText(SEVERITY_ICONS[p.severity], x + 4, rowY, color(severityColor(p.severity)), rowBg)
      let at = x + 6
      const message = p.message.replace(/\s*\n\s*/g, " ")
      at += text(buf, at, rowY, message, w - 7, ink(theme.fg), rowBg)
      const where = `${p.source ? `${p.source}${p.code ? `(${p.code})` : ""} ` : ""}[${t("Ln {0}, Col {1}", p.line + 1, p.column + 1)}]`
      if (at + 2 < x + w) text(buf, at + 2, rowY, where, x + w - at - 3, ink(theme.dim), rowBg)
    }
    return focused ? { x: x + 2 + view.cursor, y } : null
  }

  /** A click on row `row` of the content (0 is the filter). */
  click(row: number): ProblemsIntent | null {
    if (row <= 0) return null
    const index = this.scrollTop + row - 1
    if (index >= this.model.rows().length) return null
    this.model.select(index)
    return this.model.current() ? "open" : null
  }
}
