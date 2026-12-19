// The search view in the sidebar: search and replace across the workspace.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { LineMatch, WorkspaceSearchParams, WorkspaceSearchResult } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import type { FindOption } from "./find-widget"
import type { KeyInput } from "./keymap"
import { plural, t, upper } from "./l10n"
import { LineInput } from "./line-input"
import { color, rowFg, theme } from "./theme"

export type SearchField = "query" | "replace" | "include" | "exclude" | "results"

/** What a key in the search view asks the workbench to do. */
export type SearchIntent = "change" | "searchNow" | "replaceAll" | "open" | "close"

export type ResultRow =
  | { kind: "file"; path: string; count: number; collapsed: boolean }
  | { kind: "match"; path: string; match: LineMatch }

const FIELDS: SearchField[] = ["query", "replace", "include", "exclude", "results"]
const PAGE = 10

export class SearchModel {
  readonly query = new LineInput()
  readonly replace = new LineInput()
  readonly include = new LineInput()
  readonly exclude = new LineInput()
  caseSensitive = false
  regex = false
  wholeWord = false
  field: SearchField = "query"
  result: WorkspaceSearchResult | null = null
  /** Index into `rows()`. */
  selected = 0
  /** Paths of folded files. */
  private readonly collapsed = new Set<string>()

  params(): WorkspaceSearchParams {
    return {
      query: { text: this.query.text, regex: this.regex, caseSensitive: this.caseSensitive, wholeWord: this.wholeWord },
      include: this.include.text,
      exclude: this.exclude.text,
    }
  }

  toggle(option: FindOption): void {
    this[option] = !this[option]
  }

  /** Shows a new result. The selection goes to the top; folds stay for
   * files that are still there. */
  setResult(result: WorkspaceSearchResult | null): void {
    this.result = result
    this.selected = 0
    const paths = new Set(result?.files.map((f) => f.path))
    for (const path of this.collapsed) if (!paths.has(path)) this.collapsed.delete(path)
  }

  /** Each file with matches, then its matches unless it is folded. */
  rows(): ResultRow[] {
    const rows: ResultRow[] = []
    for (const file of this.result?.files ?? []) {
      const collapsed = this.collapsed.has(file.path)
      rows.push({ kind: "file", path: file.path, count: file.matches.length, collapsed })
      if (!collapsed) for (const match of file.matches) rows.push({ kind: "match", path: file.path, match })
    }
    return rows
  }

  current(): ResultRow | undefined {
    return this.rows()[this.selected]
  }

  /** The focused text field, or null when the results have focus. */
  input(): LineInput | null {
    return this.field === "results" ? null : this[this.field]
  }

  key(k: KeyInput): SearchIntent | null {
    const alt = k.meta || k.option
    if (k.name === "escape") return "close"
    if (k.name === "tab") {
      this.moveField(k.shift ? -1 : 1)
      return null
    }
    if (alt && !k.ctrl) {
      const option = ({ c: "caseSensitive", r: "regex", w: "wholeWord" } as const)[k.name as "c" | "r" | "w"]
      if (option) {
        this.toggle(option)
        return "change"
      }
    }
    const input = this.input()
    if (!input) return this.resultKey(k)
    switch (k.name) {
      case "return":
      case "enter":
        return this.field === "replace" ? "replaceAll" : "searchNow"
      case "down":
        if (this.rows().length > 0) this.field = "results"
        return null
    }
    const before = input.text
    input.key(k)
    return input.text !== before && this.field !== "replace" ? "change" : null
  }

  /** Enter on the selected row: a file row folds or unfolds, a match opens. */
  activate(): SearchIntent | null {
    const row = this.current()
    if (row?.kind === "match") return "open"
    if (row) this.fold(row.path, !row.collapsed)
    return null
  }

  private resultKey(k: KeyInput): SearchIntent | null {
    const last = this.rows().length - 1
    switch (k.name) {
      case "up":
        if (this.selected <= 0) this.field = "query"
        else this.selected--
        return null
      case "down":
        this.selected = Math.max(0, Math.min(last, this.selected + 1))
        return null
      case "pageup":
        this.selected = Math.max(0, this.selected - PAGE)
        return null
      case "pagedown":
        this.selected = Math.max(0, Math.min(last, this.selected + PAGE))
        return null
      case "home":
        this.selected = 0
        return null
      case "end":
        this.selected = Math.max(0, last)
        return null
      case "return":
      case "enter":
      case "space":
        return this.activate()
      case "left": {
        const row = this.current()
        if (row?.kind === "match") this.selected = this.rows().findIndex((r) => r.kind === "file" && r.path === row.path)
        else if (row) this.fold(row.path, true)
        return null
      }
      case "right": {
        const row = this.current()
        if (row?.kind === "file") this.fold(row.path, false)
        return null
      }
    }
    return null
  }

  private fold(path: string, collapsed: boolean): void {
    if (collapsed) this.collapsed.add(path)
    else this.collapsed.delete(path)
  }

  /** Next or previous field. The results count only when there are rows. */
  private moveField(delta: number): void {
    const fields = this.rows().length > 0 ? FIELDS : FIELDS.filter((f) => f !== "results")
    const i = Math.max(0, fields.indexOf(this.field))
    this.field = fields[(i + delta + fields.length) % fields.length]!
  }

  /** The line above the results. */
  summary(): { text: string; error: boolean } {
    const r = this.result
    if (!this.query.text || !r) return { text: "", error: false }
    if (r.error) return { text: r.error, error: true }
    if (r.matchCount === 0) return { text: t("No results"), error: false }
    const results = plural(r.matchCount, t("{0} result", r.matchCount), t("{0} results", r.matchCount))
    const files = plural(r.files.length, t("{0} file", r.files.length), t("{0} files", r.files.length))
    if (r.truncated) return { text: t("{0} in {1} (first {2} shown)", results, files, r.matchCount), error: false }
    return { text: t("{0} in {1}", results, files), error: false }
  }
}

/** The question before Replace All. A cut result gives lower bounds, since
 * replacing touches every match, not only the ones shown. */
export function replaceQuestion(result: WorkspaceSearchResult, replacement: string): string {
  const n = result.matchCount
  const f = result.files.length
  const matches = result.truncated ? t("{0}+ matches", n) : plural(n, t("{0} match", n), t("{0} matches", n))
  const files = result.truncated ? t("{0}+ files", f) : plural(f, t("{0} file", f), t("{0} files", f))
  // The key comes first: a narrow status bar cuts the end.
  return t('Press Enter again to replace {0} in {1} with "{2}".', matches, files, replacement)
}

const TOGGLES: { option: FindOption; label: string }[] = [
  { option: "caseSensitive", label: "Aa" },
  { option: "regex", label: ".*" },
  { option: "wholeWord", label: "ab" },
]

/** Rows above the results: title, four fields, summary. */
const HEADER = 6
const FIELD_ROWS: Record<Exclude<SearchField, "results">, number> = { query: 1, replace: 2, include: 3, exclude: 4 }

/** What an empty field shows. */
function placeholder(field: Exclude<SearchField, "results">): string {
  switch (field) {
    case "query":
      return t("Search")
    case "replace":
      return t("Replace")
    case "include":
      return t("files to include")
    case "exclude":
      return t("files to exclude")
  }
}
const REPLACE_ALL = "⇊"

export type SearchEvents = {
  focus: (field: SearchField) => void
  toggle: (option: FindOption) => void
  replaceAll: () => void
  /** A click on result row `index`. */
  row: (index: number) => void
}

export class SearchView extends Renderable {
  closeBrowser?: () => void
  hasFocus = false
  private scrollTop = 0
  /** The selection and result the scroll last followed. The wheel scrolls
   * freely until the selection or the result changes. */
  private followed: { selected: number; result: WorkspaceSearchResult | null } = { selected: -1, result: null }
  private hits: { row: number; start: number; end: number; act: () => void }[] = []

  constructor(
    ctx: RenderContext,
    private readonly model: SearchModel,
    private readonly events: SearchEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      const row = e.y - this.y
      const x = e.x - this.x
      if (row >= HEADER) {
        const index = this.scrollTop + row - HEADER
        if (index < this.model.rows().length) events.row(index)
        return
      }
      const hit = this.hits.find((h) => h.row === row && h.start <= x && x < h.end)
      if (hit) return hit.act()
      const field = (Object.keys(FIELD_ROWS) as (keyof typeof FIELD_ROWS)[]).find((f) => FIELD_ROWS[f] === row)
      if (field) events.focus(field)
    }
    this.onMouseScroll = (e) => {
      const rows = this.model.rows().length
      const step = e.scroll?.direction === "up" ? -3 : 3
      this.scrollTop = Math.max(0, Math.min(Math.max(0, rows - 1), this.scrollTop + step))
      this.requestRender()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, upper(t("Search")), this.closeBrowser ? w - 4 : w - 1, color(theme.fg), bg, true)
    if (this.closeBrowser && w >= 4) text(buf, this.x + w - 2, this.y, "×", 1, color(theme.fg), bg, true)
    this.hits = []
    if (this.closeBrowser) this.hits.push({ row: 0, start: w - 3, end: w, act: this.closeBrowser })

    const togglesWidth = TOGGLES.reduce((n, toggle) => n + width(toggle.label) + 1, 0)
    const short = Math.max(6, w - 2 - togglesWidth)
    this.drawField(buf, "query", short)
    let x = 1 + short + 1
    for (const { option, label } of TOGGLES) {
      const on = this.model[option]
      buf.drawText(label, this.x + x, this.y + 1, color(on ? theme.bright : theme.dim), color(on ? theme.toggleOn : theme.panel))
      this.hits.push({ row: 1, start: x, end: x + label.length, act: () => this.events.toggle(option) })
      x += label.length + 1
    }
    this.drawField(buf, "replace", short)
    buf.drawText(REPLACE_ALL, this.x + 1 + short + 1, this.y + 2, color(theme.fg), bg)
    this.hits.push({ row: 2, start: 1 + short + 1, end: 1 + short + 2, act: () => this.events.replaceAll() })
    this.drawField(buf, "include", w - 2)
    this.drawField(buf, "exclude", w - 2)

    const summary = this.model.summary()
    text(buf, this.x + 1, this.y + 5, summary.text, w - 1, color(summary.error ? theme.error : theme.dim), bg)
    this.drawResults(buf, w)
  }

  private drawField(buf: OptimizedBuffer, field: Exclude<SearchField, "results">, w: number): void {
    const y = this.y + FIELD_ROWS[field]
    const focused = this.hasFocus && this.model.field === field
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    fill(buf, this.x + 1, y, w, 1, fieldBg)
    const input = this.model[field]
    const view = input.view(w - 1)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 1, y, placeholder(field), w, color(theme.faint), fieldBg)
    if (focused) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }

  private drawResults(buf: OptimizedBuffer, w: number): void {
    const rows = this.model.rows()
    const visible = Math.max(0, this.height - HEADER)
    const selected = this.model.selected
    if (selected !== this.followed.selected || this.model.result !== this.followed.result) {
      this.followed = { selected, result: this.model.result }
      if (selected < this.scrollTop) this.scrollTop = selected
      if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - visible)))
    const focused = this.hasFocus && this.model.field === "results"
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + HEADER + i
      const isSelected = index === selected
      const bg = isSelected ? color(focused ? theme.treeSelectedFocused : theme.treeSelected) : color(theme.panel)
      fill(buf, this.x, y, w, 1, bg)
      const sel = focused && isSelected
      if (row.kind === "file") this.drawFileRow(buf, y, w, row, bg, sel)
      else this.drawMatchRow(buf, y, w, row.match, bg, sel)
    }
  }

  private drawFileRow(buf: OptimizedBuffer, y: number, w: number, row: ResultRow & { kind: "file" }, bg: RGBA, selected: boolean): void {
    const ink = (hex: string) => rowFg(selected, hex)
    const path = row.path.normalize("NFC")
    const slash = path.lastIndexOf("/")
    const name = path.slice(slash + 1)
    const folder = slash >= 0 ? path.slice(0, slash) : ""
    const count = String(row.count)
    const room = w - 1 - width(count) - 1
    let x = this.x + 1
    x += text(buf, x, y, `${row.collapsed ? "▸" : "▾"} ${name}`, room, ink(theme.bright), bg)
    if (folder && x - this.x + 1 < room) text(buf, x + 1, y, folder, room - (x - this.x) - 1, ink(theme.dim), bg)
    buf.drawText(count, this.x + w - 1 - width(count), y, ink(theme.fg), bg)
  }

  /** A match: its preview with the match marked, shifted so the match stays
   * in view in the narrow sidebar. */
  private drawMatchRow(buf: OptimizedBuffer, y: number, w: number, match: LineMatch, bg: RGBA, selected: boolean): void {
    const ink = (hex: string) => rowFg(selected, hex)
    const indent = 4
    const room = w - indent - 1
    let chars = [...match.preview.replace(/\t/g, " ")]
    let start = Math.max(0, match.start - match.previewStart)
    let end = Math.max(start, match.end - match.previewStart)
    const keep = Math.floor(room / 3)
    let lead = ""
    if (width(chars.slice(0, start).join("")) > keep) {
      const drop = start - keep
      chars = chars.slice(drop)
      start -= drop
      end -= drop
      lead = "…"
    }
    let x = this.x + indent
    if (lead) x += text(buf, x, y, lead, room, ink(theme.dim), bg)
    let used = x - this.x - indent
    chars.forEach((ch, i) => {
      const cw = width(ch)
      if (used + cw > room) return
      const hit = i >= start && i < end
      buf.drawText(ch, this.x + indent + used, y, ink(hit ? theme.bright : theme.fg), hit ? color(theme.findMatch) : bg)
      used += cw
    })
  }
}
