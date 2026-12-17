// The settings view in the sidebar: every setting with its value, edited in
// the user or the workspace settings.json.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { SettingSchema, SettingsLayer, SettingsScope, SettingsState, SettingValue } from "@vstui/protocol"
import { fill, fit, text, width, wrap } from "./draw"
import { isPrintable, type KeyInput } from "./keymap"
import { LineInput } from "./line-input"
import { plural, t, translate, upper } from "./l10n"
import { color, rowFg, theme } from "./theme"

export type SettingsField = "query" | "list" | "edit"

/** What a key in the settings view asks the workbench to do. `value: null`
 * removes the setting from the file. */
export type SettingsIntent =
  | { kind: "set"; scope: SettingsScope; key: string; value: SettingValue | null }
  | { kind: "openFile"; scope: SettingsScope }
  | { kind: "notSet"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "close" }

export type SettingsRow =
  | { kind: "errors"; count: number }
  /** Which file the Workspace tab changes; see `WORKSPACE_RULE`. */
  | { kind: "note"; text: string }
  | { kind: "group"; title: string }
  | { kind: "setting"; schema: SettingSchema; value: SettingValue; modified: boolean }

/** The name of a settings file's tab. */
function scopeName(scope: SettingsScope): string {
  return scope === "user" ? t("User") : t("Workspace")
}

/** Where workspace settings go, as the server decides (`SettingsState`). */
function workspaceRule(): string {
  return t(".vstui/settings.json wins over .vscode/settings.json, which gets changes only when there is no .vstui one.")
}

/** A setting's title, in the display language. The server's schema is in
 * English; the bundles translate its texts (see l10n-catalog.ts). */
export function settingTitle(schema: SettingSchema): string {
  return translate(schema.title)
}

const PAGE = 10

/** The value as the list shows it. */
export function formatValue(schema: SettingSchema, value: SettingValue): string {
  switch (schema.kind.type) {
    case "boolean":
      return value ? "✓" : "✗"
    case "globs": {
      const n = Array.isArray(value) ? value.length : 0
      return plural(n, t("{0} glob", n), t("{0} globs", n))
    }
    case "stringList": {
      const n = Array.isArray(value) ? value.length : 0
      return plural(n, t("{0} item", n), t("{0} items", n))
    }
    case "string":
      return value === "" ? '""' : String(value)
    case "object":
      return t("Edit in settings.json")
    default:
      return String(value)
  }
}

/** The value as the edit field starts. */
function editText(value: SettingValue): string {
  return Array.isArray(value) ? value.join(", ") : String(value)
}

/** The value typed for a setting, or the message why it is not one. */
export function parseValue(schema: SettingSchema, typed: string): { value: SettingValue } | { error: string } {
  const kind = schema.kind
  if (kind.type === "globs" || kind.type === "stringList") {
    return {
      value: typed
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p),
    }
  }
  if (kind.type === "integer") {
    const n = /^\s*-?\d+\s*$/.test(typed) ? Number(typed) : NaN
    if (Number.isSafeInteger(n) && n >= kind.min && n <= kind.max) return { value: n }
    const min = kind.min <= -Number.MAX_SAFE_INTEGER ? null : kind.min
    const max = kind.max >= Number.MAX_SAFE_INTEGER ? null : kind.max
    return { error: integerError(settingTitle(schema), min, max) }
  }
  if (kind.type === "number") {
    const n = typed.trim() === "" ? NaN : Number(typed)
    if (Number.isFinite(n) && (kind.min === null || n >= kind.min) && (kind.max === null || n <= kind.max)) return { value: n }
    return { error: numberError(settingTitle(schema), kind.min, kind.max) }
  }
  return { value: typed.trim() }
}

/** Why a typed value is no integer in the bounds, each case a sentence of its own. */
function integerError(title: string, min: number | null, max: number | null): string {
  if (min !== null && max !== null) return t("{0} must be an integer from {1} to {2}.", title, min, max)
  if (min !== null) return t("{0} must be an integer of at least {1}.", title, min)
  if (max !== null) return t("{0} must be an integer of at most {1}.", title, max)
  return t("{0} must be an integer.", title)
}

/** Why a typed value is no number in the bounds. */
function numberError(title: string, min: number | null, max: number | null): string {
  if (min !== null && max !== null) return t("{0} must be a number from {1} to {2}.", title, min, max)
  if (min !== null) return t("{0} must be a number of at least {1}.", title, min)
  if (max !== null) return t("{0} must be a number of at most {1}.", title, max)
  return t("{0} must be a number.", title)
}

export class SettingsModel {
  readonly query = new LineInput()
  /** The value being typed for an integer, text or list setting. */
  readonly edit = new LineInput()
  scope: SettingsScope = "user"
  field: SettingsField = "query"
  /** Index into `rows()`; always an errors or setting row when there is one. */
  selected = 0
  state: SettingsState | null = null

  /** Shows new settings. The selection stays on the same setting. */
  setState(state: SettingsState): void {
    const before = this.current()
    this.state = state
    if (!state.user) this.scope = "workspace"
    this.reselect(before)
  }

  /** The file of the shown scope. */
  layer(): SettingsLayer | null {
    if (!this.state) return null
    return this.scope === "user" ? this.state.user : this.state.workspace
  }

  /** The errors row when the shown file has errors, then each group with
   * the settings the query matches. */
  rows(): SettingsRow[] {
    const state = this.state
    if (!state) return []
    const rows: SettingsRow[] = []
    const layer = this.layer()
    if (layer && layer.errors.length > 0) rows.push({ kind: "errors", count: layer.errors.length })
    const query = this.query.text.trim().toLowerCase()
    // A search lists settings only.
    if (this.scope === "workspace" && layer && !query) {
      const file = layer.path.split("/").slice(-2).join("/")
      rows.push({ kind: "note", text: t("Writes to {0}", file) })
    }
    let group = ""
    for (const schema of state.schema) {
      // The query finds a setting by its translated texts and its English ones.
      const texts = [settingTitle(schema), schema.title, schema.key, translate(schema.description), schema.description]
      if (query && !texts.join("\n").toLowerCase().includes(query)) continue
      if (schema.group !== group) {
        group = schema.group
        rows.push({ kind: "group", title: translate(group) })
      }
      const own = layer?.values[schema.key]
      // The Workspace tab shows what applies without its file: a value of
      // .vscode/settings.json under .vstui/settings.json, else the user's.
      const inherited = this.scope === "workspace" ? (state.workspaceBase?.values[schema.key] ?? state.user?.values[schema.key]) : undefined
      rows.push({ kind: "setting", schema, value: own ?? inherited ?? schema.default, modified: own !== undefined })
    }
    return rows
  }

  current(): SettingsRow | undefined {
    return this.rows()[this.selected]
  }

  key(k: KeyInput): SettingsIntent | null {
    if (this.field === "edit") return this.editKey(k)
    if (k.name === "escape") return { kind: "close" }
    if (k.name === "tab") {
      this.switchScope()
      return null
    }
    if (this.field === "query") return this.queryKey(k)
    return this.listKey(k)
  }

  /** Enter on the selected row: a boolean flips, an enum moves on, other
   * settings start editing, the errors row opens the file. */
  activate(): SettingsIntent | null {
    const row = this.current()
    if (row?.kind === "errors" || row?.kind === "note") return { kind: "openFile", scope: this.scope }
    if (row?.kind !== "setting") return null
    const refused = this.refusal(row.schema)
    if (refused) return refused
    switch (row.schema.kind.type) {
      case "boolean":
        return this.set(row.schema, !row.value)
      case "enum":
        return this.cycle(1)
      case "object":
        return { kind: "openFile", scope: this.scope }
      default:
        // Editing splits the list at commas, which would split such an item.
        if (Array.isArray(row.value) && row.value.some((item) => item.includes(","))) {
          return { kind: "invalid", message: t("This list has an item with a comma. Edit it in settings.json.") }
        }
        this.field = "edit"
        this.edit.set(editText(row.value))
        return null
    }
  }

  /** The next or previous option of the selected enum setting. */
  cycle(step: 1 | -1): SettingsIntent | null {
    const row = this.current()
    if (row?.kind !== "setting" || row.schema.kind.type !== "enum") return null
    const refused = this.refusal(row.schema)
    if (refused) return refused
    const options = row.schema.kind.options
    const i = options.indexOf(String(row.value))
    return this.set(row.schema, options[(i + step + options.length) % options.length]!)
  }

  /** Removes the selected setting from the shown file. */
  reset(): SettingsIntent | null {
    const row = this.current()
    if (row?.kind !== "setting") return null
    const refused = this.refusal(row.schema)
    if (refused) return refused
    if (!row.modified) {
      const title = settingTitle(row.schema)
      const message = this.scope === "user" ? t("{0} is not set in User settings.", title) : t("{0} is not set in Workspace settings.", title)
      return { kind: "notSet", message }
    }
    return this.set(row.schema, null)
  }

  switchScope(): void {
    this.showScope(this.scope === "user" ? "workspace" : "user")
  }

  /** Shows one file's settings; user settings only when the server has them. */
  showScope(scope: SettingsScope): void {
    if (scope === "user" && !this.state?.user) return
    const before = this.current()
    this.scope = scope
    this.reselect(before)
  }

  /** Why the shown file cannot set the setting: only user settings may
   * set a user-only one. */
  private refusal(schema: SettingSchema): SettingsIntent | null {
    if (!schema.userOnly || this.scope !== "workspace") return null
    return { kind: "invalid", message: t("{0} can only be set in User settings.", settingTitle(schema)) }
  }

  private set(schema: SettingSchema, value: SettingValue | null): SettingsIntent {
    return { kind: "set", scope: this.scope, key: schema.key, value }
  }

  private queryKey(k: KeyInput): SettingsIntent | null {
    if (k.name === "down" || k.name === "return" || k.name === "enter") {
      if (this.selectable().length > 0) {
        this.field = "list"
        this.selected = this.selectable()[0]!
      }
      return null
    }
    const before = this.query.text
    this.query.key(k)
    if (this.query.text !== before) this.selected = this.selectable()[0] ?? 0
    return null
  }

  private listKey(k: KeyInput): SettingsIntent | null {
    const selectable = this.selectable()
    const at = selectable.indexOf(this.selected)
    const go = (i: number) => {
      this.selected = selectable[Math.max(0, Math.min(selectable.length - 1, i))] ?? 0
    }
    switch (k.name) {
      case "up":
        if (at <= 0) this.field = "query"
        else go(at - 1)
        return null
      case "down":
        go(at + 1)
        return null
      case "pageup":
        go(at - PAGE)
        return null
      case "pagedown":
        go(at + PAGE)
        return null
      case "home":
        go(0)
        return null
      case "end":
        go(selectable.length - 1)
        return null
      case "return":
      case "enter":
      case "space":
        return this.activate()
      case "left":
        return this.cycle(-1)
      case "right":
        return this.cycle(1)
      case "backspace":
      case "delete":
        return this.reset()
    }
    if (!k.ctrl && !k.meta && !k.option && isPrintable(k.sequence)) {
      this.field = "query"
      return this.queryKey(k)
    }
    return null
  }

  private editKey(k: KeyInput): SettingsIntent | null {
    const row = this.current()
    if (k.name === "escape" || row?.kind !== "setting") {
      this.field = "list"
      return null
    }
    if (k.name !== "return" && k.name !== "enter") {
      this.edit.key(k)
      return null
    }
    const parsed = parseValue(row.schema, this.edit.text)
    if ("error" in parsed) return { kind: "invalid", message: parsed.error }
    this.field = "list"
    return this.set(row.schema, parsed.value)
  }

  /** Indexes of the rows the selection can be on. */
  private selectable(): number[] {
    return this.rows().flatMap((r, i) => (r.kind === "group" ? [] : [i]))
  }

  /** Puts the selection back on `before` when it is still a row. */
  private reselect(before: SettingsRow | undefined): void {
    const rows = this.rows()
    const same = rows.findIndex(
      (r) =>
        (r.kind === "setting" && before?.kind === "setting" && r.schema.key === before.schema.key) ||
        (r.kind === "errors" && before?.kind === "errors") ||
        (r.kind === "note" && before?.kind === "note"),
    )
    const selectable = this.selectable()
    this.selected = same >= 0 ? same : (selectable.find((i) => i >= this.selected) ?? selectable[0] ?? 0)
  }
}

/** Rows above the list: title, search field, scope tabs. */
const HEADER = 3
/** Rows below the list: a rule, the key, three lines of description. */
const FOOTER = 5

export type SettingsEvents = {
  focus: (field: "query" | "list") => void
  scope: (scope: SettingsScope) => void
  /** A click on row `index`. */
  row: (index: number) => void
  /** A click on the value of row `index`. */
  value: (index: number) => void
}

export class SettingsView extends Renderable {
  hasFocus = false
  private scrollTop = 0
  private followed = -1
  /** Where each scope tab and value was drawn, for clicks. */
  private tabs: { start: number; end: number; scope: SettingsScope }[] = []
  private values = new Map<number, number>()

  constructor(
    ctx: RenderContext,
    private readonly model: SettingsModel,
    private readonly events: SettingsEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      const row = e.y - this.y
      const x = e.x - this.x
      if (row === 1) return events.focus("query")
      if (row === 2) {
        const tab = this.tabs.find((t) => t.start <= x && x < t.end)
        if (tab) events.scope(tab.scope)
        return
      }
      if (row < HEADER || row >= this.height - FOOTER) return
      const index = this.scrollTop + row - HEADER
      if (index >= this.model.rows().length) return
      const valueStart = this.values.get(index)
      if (valueStart !== undefined && x >= valueStart) events.value(index)
      else events.row(index)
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
    text(buf, this.x + 1, this.y, upper(t("Settings")), w - 1, color(theme.fg), bg, true)
    this.drawQuery(buf, w)
    this.drawTabs(buf, w, bg)
    this.drawList(buf, w)
    this.drawFooter(buf, w, bg)
  }

  private drawQuery(buf: OptimizedBuffer, w: number): void {
    const y = this.y + 1
    const focused = this.hasFocus && this.model.field === "query"
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    fill(buf, this.x + 1, y, w - 2, 1, fieldBg)
    const view = this.model.query.view(w - 3)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 1, y, t("Search settings"), w - 2, color(theme.faint), fieldBg)
    if (focused) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }

  private drawTabs(buf: OptimizedBuffer, w: number, bg: RGBA): void {
    this.tabs = []
    const scopes: SettingsScope[] = this.model.state?.user ? ["user", "workspace"] : ["workspace"]
    let x = 1
    for (const scope of scopes) {
      const label = ` ${scopeName(scope)} `
      const shown = scope === this.model.scope
      const used = text(buf, this.x + x, this.y + 2, label, w - x, color(shown ? theme.bright : theme.dim), shown ? color(theme.toggleOn) : bg)
      this.tabs.push({ start: x, end: x + used, scope })
      x += used + 1
    }
  }

  private drawList(buf: OptimizedBuffer, w: number): void {
    const rows = this.model.rows()
    const visible = Math.max(0, this.height - HEADER - FOOTER)
    const selected = this.model.selected
    if (selected !== this.followed) {
      this.followed = selected
      if (selected < this.scrollTop) this.scrollTop = selected
      if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - visible)))
    this.values.clear()
    const focused = this.hasFocus && this.model.field !== "query"
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + HEADER + i
      const isSelected = index === selected && row.kind !== "group"
      const bg = isSelected ? color(focused ? theme.treeSelectedFocused : theme.treeSelected) : color(theme.panel)
      const ink = (hex: string) => rowFg(focused && isSelected, hex)
      fill(buf, this.x, y, w, 1, bg)
      if (row.kind === "group") {
        text(buf, this.x + 1, y, `▾ ${row.title}`, w - 2, color(theme.fg), bg, true)
      } else if (row.kind === "errors") {
        const name = this.model.layer()?.path.split("/").pop() ?? "settings.json"
        const errors = plural(row.count, t("{0} error in {1}", row.count, name), t("{0} errors in {1}", row.count, name))
        text(buf, this.x + 1, y, `⚠ ${errors}`, w - 1, ink(theme.error), bg)
      } else if (row.kind === "note") {
        text(buf, this.x + 1, y, row.text, w - 1, ink(theme.dim), bg)
      } else {
        if (row.modified) buf.drawText("▎", this.x, y, ink(theme.accent), bg)
        // A long text takes at most half the row; the title keeps the rest.
        const value = fit(formatValue(row.schema, row.value), Math.max(1, Math.floor((w - 3) / 2)))
        const valueStart = w - 1 - width(value)
        text(buf, this.x + 2, y, settingTitle(row.schema), Math.max(0, valueStart - 3), ink(theme.fg), bg)
        buf.drawText(value, this.x + valueStart, y, ink(row.modified ? theme.bright : theme.dim), bg)
        this.values.set(index, valueStart)
      }
    }
  }

  private drawFooter(buf: OptimizedBuffer, w: number, bg: RGBA): void {
    const top = this.y + this.height - FOOTER
    if (this.height < HEADER + FOOTER + 1) return
    buf.drawText("─".repeat(w), this.x, top, color(theme.border), bg)
    const row = this.model.current()
    if (row?.kind === "errors") {
      // The path is long and the row above names the file.
      const layer = this.model.layer()
      const errors = (layer?.errors ?? []).map((e) => (layer && e.startsWith(`${layer.path}: `) ? e.slice(layer.path.length + 2) : e))
      const lines = errors.flatMap((e) => wrap(e, w - 2))
      lines.slice(0, FOOTER - 1).forEach((line, i) => text(buf, this.x + 1, top + 1 + i, line, w - 2, color(theme.error), bg))
      return
    }
    if (row?.kind === "note") {
      wrap(workspaceRule(), w - 2)
        .slice(0, FOOTER - 1)
        .forEach((line, i) => text(buf, this.x + 1, top + 1 + i, line, w - 2, color(theme.fg), bg))
      return
    }
    if (row?.kind !== "setting") return
    text(buf, this.x + 1, top + 1, row.schema.key, w - 2, color(theme.dim), bg)
    if (this.model.field === "edit") {
      const label = `${t("Value:")} `
      const x = this.x + 1 + width(label)
      buf.drawText(label, this.x + 1, top + 2, color(theme.fg), bg)
      const room = w - 2 - width(label)
      const fieldBg = color(theme.inputFocused)
      fill(buf, x, top + 2, room, 1, fieldBg)
      const view = this.model.edit.view(room - 1)
      buf.drawText(view.text, x, top + 2, color(theme.bright), fieldBg)
      if (this.hasFocus) this._ctx.setCursorPosition(x + view.cursor + 1, top + 3, true)
      text(buf, this.x + 1, top + 3, t("Enter applies, Escape cancels"), w - 2, color(theme.faint), bg)
      return
    }
    // First, so a cut description still shows it.
    const own = translate(row.schema.description)
    const description = row.schema.userOnly ? t("Only user settings can set it. {0}", own) : own
    const lines = wrap(description, w - 2)
    const shown = lines.slice(0, FOOTER - 2)
    if (lines.length > shown.length) shown[shown.length - 1] = fit(`${shown.at(-1)} …`, w - 2)
    shown.forEach((line, i) => text(buf, this.x + 1, top + 2 + i, line, w - 2, color(theme.fg), bg))
  }
}
