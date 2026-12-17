// The RUN AND DEBUG view's model: the configuration to start, then the
// VARIABLES, WATCH, CALL STACK and BREAKPOINTS sections. Variables expand
// lazily; what is expanded stays expanded from one stop to the next.

import type {
  DebugBreakpoint,
  DebugConfiguration,
  DebugFrame,
  DebugScope,
  DebugState,
  DebugThread,
  DebugVariable,
  DebugWatch,
} from "@vstui/protocol"
import { basename } from "node:path"
import type { KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { LineInput } from "./line-input"

export type Section = "variables" | "watch" | "callStack" | "breakpoints"

/** A section's title, in upper case as VS Code shows it. */
export function sectionTitle(section: Section): string {
  switch (section) {
    case "variables":
      return upper(t("Variables"))
    case "watch":
      return upper(t("Watch"))
    case "callStack":
      return upper(t("Call Stack"))
    case "breakpoints":
      return upper(t("Breakpoints"))
  }
}

export type DebugRow =
  | { kind: "config"; config: DebugConfiguration }
  | { kind: "note"; text: string }
  | { kind: "openLaunch" }
  | { kind: "section"; section: Section; open: boolean }
  | { kind: "scope"; scope: DebugScope; path: string; open: boolean }
  /** `container` is the reference of the scope or value it is in. */
  | { kind: "variable"; variable: DebugVariable; path: string; open: boolean; depth: number; container: number }
  /** `reference` 0: the server reads these itself (a scope that is not expensive). */
  | { kind: "loading"; reference: number; depth: number }
  | { kind: "watch"; watch: DebugWatch; index: number; path: string; open: boolean }
  | { kind: "addWatch" }
  /** The watch expression being typed; `index` null for a new one. */
  | { kind: "editWatch"; index: number | null }
  | { kind: "thread"; thread: DebugThread; current: boolean; reason: string | null }
  | { kind: "frame"; frame: DebugFrame; selected: boolean }
  | { kind: "breakpoint"; breakpoint: DebugBreakpoint }

/** What a key or click in the view asks the workbench to do. */
export type DebugViewIntent =
  | { kind: "close" }
  | { kind: "start" }
  | { kind: "selectAndStart" }
  | { kind: "configure" }
  | { kind: "fetch"; reference: number }
  | { kind: "frame"; frame: DebugFrame }
  | { kind: "openBreakpoint"; breakpoint: DebugBreakpoint }
  | { kind: "enableBreakpoint"; id: number; enabled: boolean }
  | { kind: "removeBreakpoint"; id: number }
  | { kind: "setWatches"; expressions: string[] }
  | { kind: "setValue"; reference: number; variable: DebugVariable }

const PAGE = 10
const EMPTY: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }

function selectable(row: DebugRow | undefined): boolean {
  return row !== undefined && row.kind !== "note" && row.kind !== "loading"
}

/** What a row is, to find it again when the rows change; null for rows that cannot be selected. */
function rowKey(row: DebugRow | undefined): string | null {
  if (!row) return null
  switch (row.kind) {
    case "note":
    case "loading":
      return null
    case "section":
      return `section/${row.section}`
    case "scope":
    case "variable":
    case "watch":
      return row.path
    case "thread":
      return `thread/${row.thread.id}`
    case "frame":
      return `frame/${row.frame.id}`
    case "breakpoint":
      return `breakpoint/${row.breakpoint.id}`
    default:
      return row.kind
  }
}

const twisty = (expandable: boolean, open: boolean) => (expandable ? (open ? "▾ " : "▸ ") : "")

/** A row as plain text, as the view shows it without colors. */
export function rowText(row: DebugRow): string {
  switch (row.kind) {
    case "config":
      return `▷ ${row.config.name}`
    case "note":
      return row.text
    case "openLaunch":
      return t("Create a launch.json File")
    case "section":
      return `${twisty(true, row.open)}${sectionTitle(row.section)}`
    case "scope":
      return `${twisty(true, row.open)}${row.scope.name}`
    case "variable":
      return `${twisty(row.variable.reference > 0, row.open)}${row.variable.name}: ${row.variable.value}`
    case "loading":
      return t("loading…")
    case "watch":
      return `${twisty(row.watch.reference > 0, row.open)}${row.watch.expression}: ${watchValue(row.watch)}`
    case "addWatch":
      return `+ ${t("Add Expression")}`
    case "editWatch":
      return ""
    case "thread": {
      const paused = row.current && row.reason ? ` ${upper(t("Paused on {0}", row.reason))}` : ""
      return `${twisty(row.current, true)}${row.thread.name}${paused}`
    }
    case "frame":
      return row.frame.path ? `${row.frame.name} ${basename(row.frame.path)} ${row.frame.line}` : row.frame.name
    case "breakpoint": {
      const b = row.breakpoint
      const detail = b.condition ?? b.hitCondition ?? b.logMessage
      return `${b.enabled ? "☑" : "☐"} ${basename(b.path)} ${b.line}${detail ? ` ${detail}` : ""}`
    }
  }
}

/** A watch's value, its error, or that there is no session to ask. */
export function watchValue(w: DebugWatch): string {
  return w.value ?? w.error ?? t("not available")
}

export class DebugViewModel {
  state: DebugState = EMPTY
  configurations: DebugConfiguration[] = []
  /** The configuration F5 starts, as the view's dropdown chooses it. */
  configIndex = 0
  /** The watch expression being typed. */
  editing: { index: number | null; input: LineInput } | null = null
  private sections: Record<Section, boolean> = { variables: true, watch: true, callStack: true, breakpoints: true }
  /** Nodes opened or closed by the person, by path; others use their default. */
  private opened = new Map<string, boolean>()
  /** Children fetched, by reference; valid until the program moves on. */
  private children = new Map<number, DebugVariable[]>()
  /** References asked for and not answered yet. */
  private requested = new Set<number>()
  /** Counts refreshes: children asked for before one are for an older stop. */
  generation = 0
  private selectedRow = 0
  /** The selected row's key: the selection follows its row when rows come and go. */
  private selectedKey: string | null = null

  setConfigurations(configs: DebugConfiguration[]): void {
    const chosen = this.configurations[this.configIndex]?.name
    this.configurations = configs
    const again = configs.findIndex((c) => c.name === chosen)
    this.configIndex = again >= 0 ? again : 0
  }

  /** The configuration F5 starts. */
  config(): DebugConfiguration | null {
    return this.configurations[this.configIndex] ?? null
  }

  setState(state: DebugState): void {
    const old = this.state
    const watchKey = (s: DebugState) => s.watches.map((w) => `${w.expression}=${w.reference}`).join("\n")
    if (state.stop !== old.stop || state.frameId !== old.frameId || !state.session || watchKey(state) !== watchKey(old)) this.refresh()
    this.state = state
  }

  /** Forgets fetched values: they are fetched again where expanded. */
  refresh(): void {
    this.children.clear()
    this.requested.clear()
    this.generation++
  }

  /** The children of `reference`, as asked for in `generation`: dropped
   * when the program moved on since, as the reference may be another
   * variable's now. */
  setChildren(reference: number, variables: DebugVariable[], generation = this.generation): void {
    if (generation !== this.generation) return
    this.children.set(reference, variables)
    this.requested.delete(reference)
  }

  /** References of expanded nodes whose children are not fetched or asked
   * for; they count as asked for now. */
  missing(): number[] {
    const refs = this.rows().flatMap((r) => (r.kind === "loading" && r.reference > 0 && !this.requested.has(r.reference) ? [r.reference] : []))
    for (const r of refs) this.requested.add(r)
    return refs
  }

  rows(): DebugRow[] {
    const rows: DebugRow[] = []
    const config = this.config()
    if (config) rows.push({ kind: "config", config })
    else rows.push({ kind: "note", text: t("No configurations in launch.json.") }, { kind: "openLaunch" })
    const s = this.state
    this.section(rows, "variables", () => {
      for (const scope of s.scopes) {
        const path = `s/${scope.name}`
        const open = this.isOpen(path, !scope.expensive)
        rows.push({ kind: "scope", scope, path, open })
        // The server reads the variables of scopes that are not expensive.
        if (open) this.addChildren(rows, scope.reference, scope.variables ?? this.children.get(scope.reference), path, 1, scope.expensive)
      }
    })
    this.section(rows, "watch", () => {
      s.watches.forEach((watch, index) => {
        if (this.editing?.index === index) return rows.push({ kind: "editWatch", index })
        const path = `w/${index}/${watch.expression}`
        const open = watch.reference > 0 && this.isOpen(path, false)
        rows.push({ kind: "watch", watch, index, path, open })
        if (open) this.addChildren(rows, watch.reference, this.children.get(watch.reference), path, 1)
      })
      rows.push(this.editing && this.editing.index === null ? { kind: "editWatch", index: null } : { kind: "addWatch" })
    })
    this.section(rows, "callStack", () => {
      for (const thread of s.threads) {
        const current = thread.id === s.threadId
        rows.push({ kind: "thread", thread, current, reason: current ? (s.session?.reason ?? null) : null })
        if (current) for (const frame of s.frames) rows.push({ kind: "frame", frame, selected: frame.id === s.frameId })
      }
    })
    this.section(rows, "breakpoints", () => {
      for (const breakpoint of s.breakpoints) rows.push({ kind: "breakpoint", breakpoint })
    })
    return rows
  }

  private section(rows: DebugRow[], section: Section, add: () => void): void {
    const open = this.sections[section]
    rows.push({ kind: "section", section, open })
    if (open) add()
  }

  /** `fetch`: the view asks for the children; else the server reads them. */
  private addChildren(rows: DebugRow[], reference: number, list: DebugVariable[] | undefined, parent: string, depth: number, fetch = true): void {
    if (!list) return void rows.push({ kind: "loading", reference: fetch ? reference : 0, depth })
    for (const variable of list) {
      const path = `${parent}/${variable.name}`
      const open = variable.reference > 0 && this.isOpen(path, false)
      rows.push({ kind: "variable", variable, path, open, depth, container: reference })
      if (open) this.addChildren(rows, variable.reference, this.children.get(variable.reference), path, depth + 1)
    }
  }

  private isOpen(path: string, fallback: boolean): boolean {
    return this.opened.get(path) ?? fallback
  }

  get selected(): number {
    return this.fix(this.rows())
  }

  selectRow(index: number): void {
    this.selectedRow = index
    this.selectedKey = rowKey(this.rows()[index])
  }

  key(k: KeyInput): DebugViewIntent | null {
    if (this.editing) return this.editKey(k)
    switch (k.name) {
      case "escape":
        return { kind: "close" }
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        return this.move(-PAGE)
      case "pagedown":
        return this.move(PAGE)
      case "home":
        return this.move(-Infinity)
      case "end":
        return this.move(Infinity)
      case "right":
        return this.expand(true)
      case "left":
        return this.expand(false)
      case "return":
      case "enter":
        return this.activate()
      case "space":
        return this.current()?.kind === "breakpoint" ? this.toggleEnabled() : this.activate()
      case "delete":
      case "backspace":
        return this.remove()
      case "f2":
        return this.rename()
    }
    return null
  }

  /** A click on row `index` at column `col` of the view: selects and activates it. */
  click(index: number, col: number): DebugViewIntent | null {
    const row = this.rows()[index]
    if (!selectable(row)) return null
    this.selectRow(index)
    if (row?.kind === "config") return { kind: col < 3 ? "start" : "selectAndStart" }
    if (row?.kind === "breakpoint" && col < 3) return this.toggleEnabled()
    // A click on a value selects it; Enter or F2 changes it.
    if (row?.kind === "variable" && row.variable.reference === 0) return null
    return this.activate()
  }

  private current(): DebugRow | undefined {
    const rows = this.rows()
    return rows[this.fix(rows)]
  }

  /** What Enter on the selected row does. */
  private activate(): DebugViewIntent | null {
    const row = this.current()
    switch (row?.kind) {
      case "config":
        return { kind: "selectAndStart" }
      case "openLaunch":
        return { kind: "configure" }
      case "section":
        this.sections[row.section] = !row.open
        return null
      case "variable":
        // A value without children: Enter changes it, as in VS Code.
        return row.variable.reference === 0 ? this.rename() : this.expand(!row.open)
      case "scope":
      case "watch":
        return this.expand(!row.open)
      case "addWatch":
        return this.edit(null, "")
      case "frame":
        return { kind: "frame", frame: row.frame }
      case "breakpoint":
        return { kind: "openBreakpoint", breakpoint: row.breakpoint }
    }
    return null
  }

  /** Opens or closes the selected node; asks for its children when none are fetched. */
  private expand(open: boolean): DebugViewIntent | null {
    const row = this.current()
    if (row?.kind === "section") {
      this.sections[row.section] = open
      return null
    }
    if (row?.kind !== "scope" && row?.kind !== "variable" && row?.kind !== "watch") return null
    const reference = row.kind === "scope" ? row.scope.reference : row.kind === "variable" ? row.variable.reference : row.watch.reference
    if (reference <= 0) return null
    this.opened.set(row.path, open)
    const known = (row.kind === "scope" && row.scope.variables) || this.children.has(reference) || this.requested.has(reference)
    if (!open || known) return null
    this.requested.add(reference)
    return { kind: "fetch", reference }
  }

  private toggleEnabled(): DebugViewIntent | null {
    const row = this.current()
    if (row?.kind !== "breakpoint") return null
    return { kind: "enableBreakpoint", id: row.breakpoint.id, enabled: !row.breakpoint.enabled }
  }

  private remove(): DebugViewIntent | null {
    const row = this.current()
    if (row?.kind === "breakpoint") return { kind: "removeBreakpoint", id: row.breakpoint.id }
    if (row?.kind === "watch") return { kind: "setWatches", expressions: this.expressions().filter((_, i) => i !== row.index) }
    return null
  }

  /** F2: edits a watch expression, or sets a variable's value. */
  private rename(): DebugViewIntent | null {
    const row = this.current()
    if (row?.kind === "watch") return this.edit(row.index, row.watch.expression)
    if (row?.kind === "variable" && this.state.session?.supportsSetVariable) return { kind: "setValue", reference: row.container, variable: row.variable }
    return null
  }

  private edit(index: number | null, text: string): null {
    const input = new LineInput()
    input.set(text)
    this.editing = { index, input }
    this.selectRow(this.rows().findIndex((r) => r.kind === "editWatch"))
    return null
  }

  private editKey(k: KeyInput): DebugViewIntent | null {
    const editing = this.editing!
    if (k.name === "escape") {
      this.editing = null
      return null
    }
    if (k.name !== "return" && k.name !== "enter") {
      editing.input.key(k)
      return null
    }
    this.editing = null
    const text = editing.input.text.trim()
    const expressions = this.expressions()
    if (editing.index === null) {
      if (!text) return null
      expressions.push(text)
    } else if (text) expressions[editing.index] = text
    else expressions.splice(editing.index, 1)
    return { kind: "setWatches", expressions }
  }

  private expressions(): string[] {
    return this.state.watches.map((w) => w.expression)
  }

  /** Moves by `delta` selectable rows, stopping at the ends. */
  private move(delta: number): null {
    const rows = this.rows()
    let at = this.fix(rows)
    const steps = Math.min(Math.abs(delta), rows.length)
    for (let step = 0; step < steps; step++) {
      let next = at + Math.sign(delta)
      while (next >= 0 && next < rows.length && !selectable(rows[next])) next += Math.sign(delta)
      if (next < 0 || next >= rows.length) break
      at = next
    }
    this.selectRow(at)
    return null
  }

  /** The selected row, moved to a selectable one when the rows changed under it. */
  private fix(rows: DebugRow[]): number {
    const found = this.selectedKey === null ? -1 : rows.findIndex((r) => rowKey(r) === this.selectedKey)
    if (found >= 0) return (this.selectedRow = found)
    // The row is gone, maybe for a moment: the key stays to find it again.
    let at = Math.max(0, Math.min(this.selectedRow, rows.length - 1))
    while (at < rows.length - 1 && !selectable(rows[at])) at++
    while (at > 0 && !selectable(rows[at])) at--
    this.selectedRow = at
    return at
  }
}
