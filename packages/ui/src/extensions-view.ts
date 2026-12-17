// The extensions view in the sidebar: the installed extensions, or with a
// query, the marketplace (Open VSX) results.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import { localTitle } from "./commands"
import { fill, fit, text, width, wrap } from "./draw"
import type { GalleryExtension } from "./extensions/gallery"
import type { ExtensionInfo } from "./extensions/protocol"
import { isPrintable, type KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { LineInput } from "./line-input"
import { color, rowFg, theme } from "./theme"

export type ExtensionsField = "query" | "list"

export type ExtensionsIntent =
  | { kind: "search"; query: string }
  | { kind: "install"; namespace: string; name: string }
  | { kind: "setEnabled"; id: string; enabled: boolean }
  | { kind: "uninstall"; id: string; name: string }
  | { kind: "details"; info: ExtensionInfo }
  | { kind: "close" }

export type ExtensionsRow = { kind: "installed"; info: ExtensionInfo } | { kind: "result"; result: GalleryExtension }

const PAGE = 10

/** 1234567 as "1.2M", as VS Code shows install counts. */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`
  return String(n)
}

export class ExtensionsModel {
  readonly query = new LineInput()
  field: ExtensionsField = "query"
  selected = 0
  installed: ExtensionInfo[] = []
  /** Results for `resultsQuery`; null before the first answer. */
  results: GalleryExtension[] | null = null
  resultsQuery = ""
  searching = false
  error: string | null = null
  /** What runs now, such as "Installing Python…". */
  busy: string | null = null

  setInstalled(list: ExtensionInfo[]): void {
    const before = this.current()
    this.installed = list
    const rows = this.rows()
    const same = rows.findIndex((r) => before && key(r) === key(before))
    this.selected = same >= 0 ? same : Math.min(this.selected, Math.max(0, rows.length - 1))
  }

  /** Takes search results; answers for an older query are dropped. */
  setResults(query: string, results: GalleryExtension[], error: string | null): void {
    if (query !== this.query.text.trim()) return
    this.searching = false
    this.results = results
    this.resultsQuery = query
    this.error = error
    this.selected = Math.min(this.selected, Math.max(0, results.length - 1))
  }

  marketplace(): boolean {
    return this.query.text.trim() !== ""
  }

  rows(): ExtensionsRow[] {
    if (!this.marketplace()) return this.installed.map((info) => ({ kind: "installed", info }))
    return (this.results ?? []).map((result) => ({ kind: "result", result }))
  }

  current(): ExtensionsRow | undefined {
    return this.rows()[this.selected]
  }

  /** The installed extension a result is, if it is installed. */
  installedAs(result: GalleryExtension): ExtensionInfo | undefined {
    const id = `${result.namespace}.${result.name}`.toLowerCase()
    return this.installed.find((e) => e.key === id)
  }

  key(k: KeyInput): ExtensionsIntent | null {
    if (k.name === "escape") return { kind: "close" }
    return this.field === "query" ? this.queryKey(k) : this.listKey(k)
  }

  private queryKey(k: KeyInput): ExtensionsIntent | null {
    switch (k.name) {
      case "down":
      case "tab":
        if (this.rows().length > 0) {
          this.field = "list"
          this.selected = 0
        }
        return null
      case "return":
      case "enter":
        return this.search()
    }
    const before = this.query.text
    this.query.key(k)
    if (this.query.text === before) return null
    this.selected = 0
    return this.search()
  }

  /** Searches for the query; an empty one shows the installed list. */
  private search(): ExtensionsIntent | null {
    const query = this.query.text.trim()
    if (!query) {
      this.searching = false
      return null
    }
    this.searching = true
    return { kind: "search", query }
  }

  private listKey(k: KeyInput): ExtensionsIntent | null {
    const count = this.rows().length
    const go = (i: number) => {
      this.selected = Math.max(0, Math.min(count - 1, i))
    }
    switch (k.name) {
      case "up":
        if (this.selected <= 0) this.field = "query"
        else go(this.selected - 1)
        return null
      case "down":
        go(this.selected + 1)
        return null
      case "pageup":
        go(this.selected - PAGE)
        return null
      case "pagedown":
        go(this.selected + PAGE)
        return null
      case "home":
        go(0)
        return null
      case "end":
        go(count - 1)
        return null
      case "return":
      case "enter":
        return this.activate()
      case "delete":
      case "backspace": {
        const info = this.info()
        return info ? { kind: "uninstall", id: info.id, name: info.displayName || info.name } : null
      }
    }
    if (!k.ctrl && !k.meta && !k.option && (k.sequence === "e" || k.sequence === "d")) {
      const info = this.info()
      return info ? { kind: "setEnabled", id: info.id, enabled: k.sequence === "e" } : null
    }
    if (!k.ctrl && !k.meta && !k.option && isPrintable(k.sequence)) {
      this.field = "query"
      return this.queryKey(k)
    }
    return null
  }

  /** Enter: a result installs, an installed extension shows its details. */
  activate(): ExtensionsIntent | null {
    const row = this.current()
    if (!row) return null
    if (row.kind === "installed") return { kind: "details", info: row.info }
    return { kind: "install", namespace: row.result.namespace, name: row.result.name }
  }

  /** The installed extension of the selected row. */
  private info(): ExtensionInfo | undefined {
    const row = this.current()
    if (!row) return undefined
    return row.kind === "installed" ? row.info : this.installedAs(row.result)
  }
}

function key(row: ExtensionsRow): string {
  return row.kind === "installed" ? row.info.key : `${row.result.namespace}.${row.result.name}`.toLowerCase()
}

export type ExtensionsEvents = {
  focus: (field: ExtensionsField) => void
  row: (index: number) => void
}

/** The title, the query and the list heading. */
const HEADER = 3
/** The line and the selected extension's details. */
const FOOTER = 6

export class ExtensionsView extends Renderable {
  hasFocus = false
  private scrollTop = 0
  private followed = -1

  constructor(
    ctx: RenderContext,
    private readonly model: ExtensionsModel,
    events: ExtensionsEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      const row = e.y - this.y
      if (row === 1) return events.focus("query")
      if (row < HEADER || row >= this.height - FOOTER) return
      const index = this.scrollTop + row - HEADER
      if (index < this.model.rows().length) events.row(index)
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
    text(buf, this.x + 1, this.y, upper(t("Extensions")), w - 1, color(theme.fg), bg, true)
    this.drawQuery(buf, w)
    this.drawList(buf, w, bg)
    this.drawFooter(buf, w, bg)
  }

  private drawQuery(buf: OptimizedBuffer, w: number): void {
    const y = this.y + 1
    const focused = this.hasFocus && this.model.field === "query"
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    fill(buf, this.x + 1, y, w - 2, 1, fieldBg)
    const view = this.model.query.view(w - 3)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 1, y, t("Search Extensions in Open VSX"), w - 2, color(theme.faint), fieldBg)
    if (focused) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }

  private drawList(buf: OptimizedBuffer, w: number, bg: RGBA): void {
    const m = this.model
    const rows = m.rows()
    const heading = m.marketplace() ? upper(t("Marketplace")) : `${upper(t("Installed"))}  ${m.installed.length}`
    text(buf, this.x + 1, this.y + 2, heading, w - 2, color(theme.dim), bg, true)
    const visible = Math.max(0, this.height - HEADER - FOOTER)
    if (rows.length === 0) {
      const note = m.marketplace()
        ? m.searching
          ? t("Searching…")
          : (m.error ?? (m.results ? t("No extensions found.") : ""))
        : t("No extensions installed. Type to search Open VSX, or run {0}", localTitle("Extensions: Install from VSIX..."))
      wrap(note, w - 2)
        .slice(0, visible)
        .forEach((line, i) => text(buf, this.x + 1, this.y + HEADER + i, line, w - 2, color(m.error ? theme.error : theme.faint), bg))
      return
    }
    const selected = m.selected
    if (selected !== this.followed) {
      this.followed = selected
      if (selected < this.scrollTop) this.scrollTop = selected
      if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - visible)))
    const focused = this.hasFocus && m.field === "list"
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + HEADER + i
      const rowBg = index === selected && m.field === "list" ? color(focused ? theme.treeSelectedFocused : theme.treeSelected) : bg
      fill(buf, this.x, y, w, 1, rowBg)
      const sel = focused && index === selected
      if (row.kind === "installed") this.drawInstalled(buf, y, w, row.info, rowBg, sel)
      else this.drawResult(buf, y, w, row.result, rowBg, sel)
    }
  }

  private drawInstalled(buf: OptimizedBuffer, y: number, w: number, info: ExtensionInfo, bg: RGBA, selected: boolean): void {
    const fg = rowFg(selected, info.enabled ? theme.fg : theme.faint)
    const mark = info.activationError ? "⚠" : !info.enabled ? t("Disabled") : info.restricted ? t("Restricted") : ""
    const right = mark || `v${info.version}`
    const rightWidth = width(right)
    text(buf, this.x + 1, y, info.displayName || info.name, Math.max(0, w - rightWidth - 3), fg, bg)
    buf.drawText(right, this.x + w - 1 - rightWidth, y, rowFg(selected, info.activationError ? theme.error : theme.dim), bg)
  }

  private drawResult(buf: OptimizedBuffer, y: number, w: number, result: GalleryExtension, bg: RGBA, selected: boolean): void {
    const ink = (hex: string) => rowFg(selected, hex)
    const installed = this.model.installedAs(result)
    const right = installed ? t("Installed") : `↓${formatCount(result.downloadCount)}`
    const rightWidth = width(right)
    const used = text(buf, this.x + 1, y, result.displayName || result.name, Math.max(0, w - rightWidth - 3), ink(theme.fg), bg)
    text(buf, this.x + 2 + used, y, result.namespace, Math.max(0, w - rightWidth - used - 4), ink(theme.dim), bg)
    buf.drawText(right, this.x + w - 1 - rightWidth, y, ink(theme.dim), bg)
  }

  private drawFooter(buf: OptimizedBuffer, w: number, bg: RGBA): void {
    const m = this.model
    const top = this.y + this.height - FOOTER
    if (this.height < HEADER + FOOTER + 1) return
    buf.drawText("─".repeat(w), this.x, top, color(theme.border), bg)
    const line = (i: number, s: string, fg: RGBA) => text(buf, this.x + 1, top + 1 + i, s, w - 2, fg, bg)
    if (m.busy) line(0, m.busy, color(theme.bright))
    const row = m.current()
    const lines: { text: string; fg: RGBA }[] = []
    if (row?.kind === "installed") {
      const info = row.info
      const state = info.activationError
        ? t("Activation failed: {0}", info.activationError)
        : !info.enabled
          ? t("Disabled")
          : info.restricted
            ? t("Disabled in Restricted Mode")
            : info.active
            ? t("Active")
            : t("Starts when needed")
      lines.push({ text: `${info.id} v${info.version}`, fg: color(theme.dim) })
      lines.push({ text: state, fg: color(info.activationError ? theme.error : theme.dim) })
      for (const l of wrap(info.description, w - 2)) lines.push({ text: l, fg: color(theme.fg) })
      lines.length = Math.min(lines.length, FOOTER - 3)
      lines.push({ text: info.enabled ? t("Enter details · d disable · Del remove") : t("Enter details · e enable · Del remove"), fg: color(theme.faint) })
    } else if (row?.kind === "result") {
      const r = row.result
      lines.push({ text: `${r.namespace}.${r.name} v${r.version}`, fg: color(theme.dim) })
      for (const l of wrap(r.description, w - 2)) lines.push({ text: l, fg: color(theme.fg) })
      lines.length = Math.min(lines.length, FOOTER - 3)
      lines.push({ text: m.installedAs(r) ? t("Installed · Enter updates") : t("Enter installs"), fg: color(theme.faint) })
    }
    lines.push({ text: t("Node fs in extensions sees the local disk only."), fg: color(theme.faint) })
    const start = m.busy ? 1 : 0
    lines.slice(0, FOOTER - 1 - start).forEach((l, i) => line(start + i, fit(l.text, w - 2), l.fg))
  }
}
