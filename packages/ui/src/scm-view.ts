// The source control view in the sidebar: changes, staging and commit.

import { Renderable, RGBA, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { ChangeKind, ScmChange, ScmRepo, ScmStatus } from "@vstui/protocol"
import { accentColor } from "./chat-appearance"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { plural, t, upper } from "./l10n"
import { LineInput } from "./line-input"
import { color, currentTheme, rowFg, theme } from "./theme"

export type ScmGroup = "merge" | "staged" | "changes"

export type ScmRow =
  | { kind: "group"; group: ScmGroup; count: number; collapsed: boolean }
  | { kind: "file"; group: ScmGroup; change: ScmChange }

/** What a key in the view asks the workbench to do. */
export type ScmIntent = "commit" | "open" | "toggleStage" | "discard" | "init" | "close"

export type ScmAction = "stage" | "unstage" | "discard"

const GROUPS: ScmGroup[] = ["merge", "staged", "changes"]

/** A group's title, as VS Code's source control view shows it. */
function groupTitle(group: ScmGroup): string {
  switch (group) {
    case "merge":
      return t("Merge Changes")
    case "staged":
      return t("Staged Changes")
    case "changes":
      return t("Changes")
  }
}

/** Row actions left to right, as drawn. */
const GROUP_ACTIONS: Record<ScmGroup, ScmAction[]> = { merge: ["stage"], staged: ["unstage"], changes: ["discard", "stage"] }
const ACTION_ICONS: Record<ScmAction, string> = { discard: "↶", stage: "+", unstage: "-" }
const PAGE = 10

/** Identifies a row across status changes. */
const rowKey = (row: ScmRow) => (row.kind === "group" ? `${row.group}:` : `${row.group}:${row.change.path}`)

export class ScmModel {
  readonly message = new LineInput()
  status: ScmStatus | null = null
  field: "message" | "list" = "message"
  /** Index into `rows()`. */
  selected = 0
  private readonly collapsed = new Set<ScmGroup>()

  /** Shows a new status. The selection stays on its row; when that file
   * left its group (staged, discarded) it goes to the next file of the
   * group, else the one before, else the group. */
  setStatus(status: ScmStatus): void {
    const rows = this.rows()
    const old = rows[this.selected]
    const wanted: string[] = []
    if (old) {
      wanted.push(rowKey(old))
      if (old.kind === "file") {
        const siblings = rows.filter((r) => r.kind === "file" && r.group === old.group).map(rowKey)
        const i = siblings.indexOf(rowKey(old))
        wanted.push(...siblings.slice(i + 1), ...siblings.slice(0, i).reverse(), `${old.group}:`)
      }
    }
    this.status = status
    const next = this.rows().map(rowKey)
    const found = wanted.map((k) => next.indexOf(k)).find((i) => i >= 0)
    this.selected = found ?? Math.max(0, Math.min(this.selected, next.length - 1))
    if (next.length === 0) this.field = "message"
  }

  /** Each non-empty group, then its files unless it is folded. */
  rows(): ScmRow[] {
    const repo = this.status?.repo
    if (!repo) return []
    const rows: ScmRow[] = []
    for (const group of GROUPS) {
      const changes = repo[group]
      if (changes.length === 0) continue
      const collapsed = this.collapsed.has(group)
      rows.push({ kind: "group", group, count: changes.length, collapsed })
      if (!collapsed) for (const change of changes) rows.push({ kind: "file", group, change })
    }
    return rows
  }

  current(): ScmRow | undefined {
    return this.rows()[this.selected]
  }

  /** The changes the selected row stands for: a group's all, or one file. */
  targets(): { group: ScmGroup; changes: ScmChange[] } | null {
    const row = this.current()
    if (!row) return null
    if (row.kind === "file") return { group: row.group, changes: [row.change] }
    return { group: row.group, changes: this.status?.repo?.[row.group] ?? [] }
  }

  actions(row: ScmRow): ScmAction[] {
    return GROUP_ACTIONS[row.group]
  }

  key(k: KeyInput): ScmIntent | null {
    if (k.name === "escape") return "close"
    const status = this.status
    if (status && !status.repo) return isEnter(k) && !status.gitMissing ? "init" : null
    if (k.name === "tab") {
      this.field = this.field === "message" && this.rows().length > 0 ? "list" : "message"
      return null
    }
    if (this.field === "list") return this.listKey(k)
    if (isEnter(k)) return "commit"
    if (k.name === "down") {
      if (this.rows().length > 0) this.field = "list"
      return null
    }
    this.message.key(k)
    return null
  }

  /** Enter on the selected row: a group folds or unfolds, a file opens. */
  activate(): ScmIntent | null {
    const row = this.current()
    if (row?.kind === "file") return "open"
    if (row) this.fold(row.group, !row.collapsed)
    return null
  }

  private listKey(k: KeyInput): ScmIntent | null {
    const last = this.rows().length - 1
    const row = this.current()
    switch (k.name) {
      case "up":
        if (this.selected <= 0) this.field = "message"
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
        return this.activate()
      case "space":
        return row ? "toggleStage" : null
      case "delete":
      case "backspace":
        return row?.group === "changes" ? "discard" : null
      case "left":
        if (row?.kind === "file") this.selected = this.rows().findIndex((r) => r.kind === "group" && r.group === row.group)
        else if (row) this.fold(row.group, true)
        return null
      case "right":
        if (row?.kind === "group") this.fold(row.group, false)
        return null
    }
    return null
  }

  private fold(group: ScmGroup, collapsed: boolean): void {
    if (collapsed) this.collapsed.add(group)
    else this.collapsed.delete(group)
  }
}

function isEnter(k: KeyInput): boolean {
  return k.name === "return" || k.name === "enter"
}

const LETTERS: Record<ChangeKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  untracked: "U",
  conflict: "!",
}

/** VS Code's letter for a kind of change. */
export function changeLetter(kind: ChangeKind): string {
  return LETTERS[kind]
}

/** VS Code's color for a kind of change, as a hex string. */
export function changeColor(kind: ChangeKind): string {
  switch (kind) {
    case "modified":
    case "typeChanged":
      return theme.modified
    case "added":
    case "renamed":
    case "copied":
      return theme.added
    case "untracked":
      return theme.untracked
    case "deleted":
      return theme.deleted
    case "conflict":
      return theme.conflict
  }
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** The question before a discard. Untracked files are deleted, so the
 * question says so. */
export function discardQuestion(changes: ScmChange[]): string {
  const untracked = changes.filter((c) => c.kind === "untracked").length
  const tracked = changes.length - untracked
  if (changes.length === 1) {
    const name = fileName(changes[0]!.path)
    return untracked ? t("Press Delete again to delete untracked file {0}.", name) : t("Press Delete again to discard changes in {0}.", name)
  }
  const changed = plural(tracked, t("{0} change", tracked), t("{0} changes", tracked))
  const deleted = plural(untracked, t("{0} untracked file", untracked), t("{0} untracked files", untracked))
  if (untracked === 0) return t("Press Delete again to discard {0}.", changed)
  if (tracked === 0) return t("Press Delete again to delete {0}.", deleted)
  return t("Press Delete again to discard {0} and delete {1}.", changed, deleted)
}

/** The branch for the status bar; behind and ahead when either is not 0. */
export function branchLabel(repo: ScmRepo, icon: string, room?: number): string {
  const sync = repo.ahead || repo.behind ? ` ↓${repo.behind} ↑${repo.ahead}` : ""
  const name = `${icon} ${repo.branch}`
  if (room !== undefined && room >= width(sync) + 5) return fit(name, room - width(sync)) + sync
  return name + sync
}

/** Entries over all groups; a file in two groups counts twice (VS Code). */
export function badgeCount(status: ScmStatus | null): number {
  const repo = status?.repo
  return repo ? repo.merge.length + repo.staged.length + repo.changes.length : 0
}

/**
 * The kind of every changed file and of every folder above one, up to the
 * repository's top, by absolute NFC path. A file in several groups takes
 * Merge, then Changes, then Staged. A folder is a conflict when one is
 * inside, else modified.
 */
export function decorations(status: ScmStatus | null): Map<string, ChangeKind> {
  const map = new Map<string, ChangeKind>()
  const repo = status?.repo
  if (!repo) return map
  const root = repo.root.normalize("NFC")
  for (const group of ["staged", "changes", "merge"] as const) {
    for (const change of repo[group]) map.set(`${root}/${change.path}`.normalize("NFC"), change.kind)
  }
  const folders = new Map<string, ChangeKind>()
  for (const [path, kind] of map) {
    for (let dir = path.slice(0, path.lastIndexOf("/")); dir.length > root.length; dir = dir.slice(0, dir.lastIndexOf("/"))) {
      if (kind === "conflict") folders.set(dir, "conflict")
      else if (!folders.has(dir)) folders.set(dir, "modified")
    }
  }
  for (const [dir, kind] of folders) map.set(dir, kind)
  return map
}

export type ScmEvents = {
  focus: () => void
  commit: () => void
  init: () => void
  /** A click on an action of row `index`. */
  action: (index: number, action: ScmAction) => void
  /** A click elsewhere on row `index`. */
  row: (index: number) => void
}

/** A low-contrast hover fill derived from the surface and its own text. */
export function hoverFill(bg: RGBA, fg: RGBA): RGBA {
  return RGBA.fromValues(bg.r * 0.92 + fg.r * 0.08, bg.g * 0.92 + fg.g * 0.08, bg.b * 0.92 + fg.b * 0.08)
}

export class ScmView extends Renderable {
  hasFocus = false
  workspace = false
  accent?: string

  private get workspaceAccent(): string {
    return accentColor(this.accent ?? currentTheme().appearance.accent ?? this.colors.accent ?? "coral")
  }

  private get colors() {
    return this.workspace ? currentTheme().workspace : {}
  }

  private get inset(): number {
    if (!this.workspace || this.width < 32) return 1
    return this.width < 60 ? 2 : 4
  }

  private get controlWidth(): number {
    return this.width - this.inset * 2 - (this.workspace ? 0 : 1)
  }

  private get docked(): boolean {
    return this.workspace && this.height >= 12
  }

  private get listTop(): number {
    return this.docked ? 4 : 3
  }

  private get controlPadding(): number {
    return this.workspace && this.height >= 22 && this.width >= 20 ? 1 : 0
  }

  private get messageRow(): number {
    return this.docked ? this.height - 4 - this.controlPadding * 3 : 1
  }

  private get commitRow(): number {
    return this.docked ? this.height - 2 - this.controlPadding : 2
  }

  /** Leave air between files only when every change still fits. Rendering,
   * scrolling and pointer hit testing must all use the same row positions. */
  private listLayout(count: number): { step: number; visible: number } {
    const bottom = this.docked ? this.messageRow - this.controlPadding - 1 : this.height
    const height = Math.max(0, bottom - this.listTop)
    const step = this.controlPadding && count * 2 - 1 <= height ? 2 : 1
    return { step, visible: Math.ceil(height / step) }
  }

  private insidePanel(x: number): boolean {
    return !this.workspace || (x >= this.inset && x < this.width - this.inset)
  }

  private scrollTop = 0
  /** View-relative so the hover follows the pointer as the list scrolls. */
  private hoverRow = -1
  /** The selection and status the scroll last followed. The wheel scrolls
   * freely until either changes. */
  private followed: { selected: number; status: ScmStatus | null; visible: number } = { selected: -1, status: null, visible: 0 }

  constructor(
    ctx: RenderContext,
    private readonly model: ScmModel,
    private readonly events: ScmEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      this.click(e.y - this.y, e.x - this.x)
    }
    this.onMouseMove = (e) => {
      const row = this.insidePanel(e.x - this.x) ? e.y - this.y : -1
      if (row !== this.hoverRow) {
        this.hoverRow = row
        this.requestRender()
      }
    }
    this.onMouseOut = () => {
      this.hoverRow = -1
      this.requestRender()
    }
    this.onMouseScroll = (e) => {
      const rows = this.model.rows().length
      const step = e.scroll?.direction === "up" ? -3 : 3
      const { visible } = this.listLayout(rows)
      this.scrollTop = Math.max(0, Math.min(rows - visible, this.scrollTop + step))
      this.requestRender()
    }
  }

  private click(row: number, x: number): void {
    const status = this.model.status
    if (!status || !this.insidePanel(x)) return
    if (!status.repo) {
      if (row === this.listTop && !status.gitMissing) this.events.init()
      return
    }
    if (Math.abs(row - this.messageRow) <= this.controlPadding) return this.events.focus()
    if (Math.abs(row - this.commitRow) <= this.controlPadding) return this.events.commit()
    const rows = this.model.rows()
    const { step, visible } = this.listLayout(rows.length)
    const offset = row - this.listTop
    if (offset < 0 || offset % step !== 0 || offset >= visible * step) return
    const index = this.scrollTop + offset / step
    const target = rows[index]
    if (!target) return
    const hit = this.actionCells(target).find((a) => a.x === x)
    if (hit) this.events.action(index, hit.action)
    else this.events.row(index)
  }

  /** Where a row's actions are, in cells from the view's left edge: right-
   * aligned before the count or letter. Clickable on every row. */
  private actionCells(row: ScmRow): { action: ScmAction; x: number }[] {
    const actions = this.model.actions(row)
    const tailX = this.tailX(row)
    const gap = this.workspace && this.width >= 32 ? 3 : 2
    const cells = actions.map((action, i) => ({ action, x: tailX - (actions.length - i) * gap }))
    return this.workspace ? cells.filter(cell => cell.x >= this.inset + 5) : cells
  }

  private tailX(row: ScmRow): number {
    return Math.max(0, this.width - this.inset - 1 - width(this.tail(row)))
  }

  /** The count of a group row, the letter of a file row. */
  private tail(row: ScmRow): string {
    if (row.kind === "file") return changeLetter(row.change.kind)
    return `${row.count}${this.model.status?.repo?.truncated ? "+" : ""}`
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    if (this.width < 5 || this.height < 4) return
    const palette = this.colors
    const bg = color(palette["git.background"] ?? theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const status = this.model.status
    if (this.workspace) {
      const left = this.x + this.inset
      const span = this.controlWidth
      const y = this.y + (this.docked ? 1 : 0)
      text(buf, left + 1, y, "Git", span - 1, color(palette["git.header"] ?? theme.bright), bg, true)
      if (status?.repo && span >= 10) {
        const branch = branchLabel(status.repo, "⑂", span - 7)
        const room = Math.min(width(branch), span - 7)
        text(buf, left + span - 1 - room, y, branch, room, color(palette["git.branch"] ?? theme.dim), bg)
      }
      if (this.docked) text(buf, left, y + 1, "─".repeat(span), span, color(palette["git.border"] ?? palette.border ?? theme.border), bg)
    } else {
      fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
      text(buf, this.x + 1, this.y, upper(t("Source Control")), w - 1, color(theme.fg), bg, true)
    }
    if (!status) return
    if (!status.repo) {
      const line = status.gitMissing ? t("Git was not found.") : t("No git repository.")
      this.drawNotice(buf, this.listTop - 1, line, bg)
      if (!status.gitMissing) this.drawButton(buf, this.listTop, t("Initialize Repository"))
      return
    }
    this.drawMessage(buf)
    this.drawButton(buf, this.commitRow, `✓ ${t("Commit")}`)
    const rows = this.model.rows()
    if (rows.length === 0) this.drawNotice(buf, this.listTop, t("No changes"), bg)
    else this.drawRows(buf, rows, w)
  }

  private drawNotice(buf: OptimizedBuffer, row: number, label: string, bg: RGBA): void {
    const x = this.workspace ? Math.max(this.inset, Math.floor((this.width - width(label)) / 2)) : 1
    text(buf, this.x + x, this.y + row, label, this.width - 2 * this.inset, color(this.colors["git.foreground"] ?? theme.dim), bg)
  }

  private drawMessage(buf: OptimizedBuffer): void {
    const y = this.y + this.messageRow
    const focused = this.hasFocus && this.model.field === "message"
    const palette = this.colors
    const fieldBg = color(palette["git.inputBackground"] ?? (focused ? theme.inputFocused : theme.input))
    const fg = color(palette["git.inputForeground"] ?? theme.bright)
    const pad = this.controlPadding
    const hovered = Math.abs(this.hoverRow - this.messageRow) <= pad
    const bg = this.workspace && !focused && hovered ? hoverFill(fieldBg, fg) : fieldBg
    const span = this.controlWidth
    const left = this.x + this.inset
    const x = left + (this.workspace ? 1 + pad : 0)
    fill(buf, left, y - pad, span, 1 + pad * 2, bg)
    if (focused && this.workspace) buf.drawText("▎", left, y, color(this.workspaceAccent), bg)
    const room = this.workspace ? span - 2 - pad * 2 : span - 1
    const view = this.model.message.view(room)
    if (view.text) buf.drawText(view.text, x, y, fg, bg)
    else {
      const hint = t("Message (Enter to commit)")
      const compact = this.workspace && width(hint) > room
      const label = compact ? hint.replace(/\s*\([^()]*\)$/, "") : hint
      text(buf, x, y, label, this.workspace ? room : span, color(palette["git.placeholder"] ?? theme.faint), bg)
    }
    if (focused) this._ctx.setCursorPosition(x + view.cursor + 1, y + 1, true)
  }

  private drawButton(buf: OptimizedBuffer, row: number, label: string): void {
    const y = this.y + row
    const span = this.controlWidth
    const left = this.x + this.inset
    const surface = color(this.colors["git.buttonBackground"] ?? (this.docked ? theme.treeSelected : theme.button))
    const fg = color(this.colors["git.buttonForeground"] ?? (this.docked ? theme.bright : theme.buttonFg))
    const pad = this.model.status?.repo ? this.controlPadding : 0
    const hovered = Math.abs(this.hoverRow - row) <= pad
    const bg = this.workspace && hovered ? hoverFill(surface, fg) : surface
    fill(buf, left, y - pad, span, 1 + pad * 2, bg)
    const x = left + Math.max(0, Math.floor((span - width(label)) / 2))
    text(buf, x, y, label, span, fg, bg, this.workspace)
  }

  private drawRows(buf: OptimizedBuffer, rows: ScmRow[], w: number): void {
    const { step, visible } = this.listLayout(rows.length)
    const selected = this.model.selected
    if (selected !== this.followed.selected || this.model.status !== this.followed.status || (this.workspace && visible !== this.followed.visible)) {
      this.followed = { selected, status: this.model.status, visible }
      if (selected < this.scrollTop) this.scrollTop = selected
      if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - visible)))
    const focused = this.hasFocus && this.model.field === "list"
    const palette = this.colors
    const bg = color(palette["git.background"] ?? theme.panel)
    const selection = color(palette["git.selectionBackground"] ?? (focused ? theme.treeSelectedFocused : theme.treeSelected))
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const rowY = this.listTop + i * step
      const y = this.y + rowY
      const hovered = this.hoverRow === rowY
      const active = selected === index
      const rowBg = active ? selection : this.workspace && hovered ? hoverFill(bg, color(palette["git.foreground"] ?? theme.fg)) : bg
      if (this.workspace) {
        fill(buf, this.x + this.inset, y, this.controlWidth, 1, rowBg)
        if (active && focused) buf.drawText("▎", this.x + this.inset, y, color(this.workspaceAccent), rowBg)
      } else fill(buf, this.x, y, w, 1, rowBg)
      this.drawRow(buf, y, row, rowBg, active || hovered, active && (focused || !!palette["git.selectionForeground"]))
    }
  }

  private drawRow(buf: OptimizedBuffer, y: number, row: ScmRow, bg: RGBA, showActions: boolean, selected: boolean): void {
    const palette = this.colors
    const ink = (hex: string) => selected && palette["git.selectionForeground"]
      ? color(palette["git.selectionForeground"])
      : rowFg(selected, hex)
    const tail = this.tail(row)
    const tailX = this.tailX(row)
    const cells = showActions ? this.actionCells(row) : []
    const room = (cells[0]?.x ?? tailX) - 1
    const start = this.workspace ? this.inset + 1 : 1
    if (row.kind === "group") {
      const title = (row.collapsed ? "▸ " : "▾ ") + groupTitle(row.group)
      text(buf, this.x + start, y, title, room - start, ink(palette["git.header"] ?? theme.fg), bg, true)
      text(buf, this.x + tailX, y, tail, this.width - tailX, ink(this.workspace ? theme.dim : theme.fg), bg)
    } else {
      const path = row.change.path.normalize("NFC")
      const slash = path.lastIndexOf("/")
      const status = ink(changeColor(row.change.kind))
      const fg = this.workspace ? ink(palette["git.foreground"] ?? theme.fg) : status
      let x = this.workspace && room - start < 5 ? start : start + 2
      x += text(buf, this.x + x, y, path.slice(slash + 1), room - x, fg, bg)
      const gap = this.workspace ? 2 : 1
      if (slash >= 0 && room - x - gap >= (this.workspace ? 3 : 1)) {
        text(buf, this.x + x + gap, y, path.slice(0, slash), room - x - gap, ink(theme.dim), bg)
      }
      text(buf, this.x + tailX, y, tail, this.width - tailX, status, bg, this.workspace)
    }
    for (const { action, x } of cells) {
      const fg = this.workspace && action !== "discard" ? this.workspaceAccent : theme.bright
      buf.drawText(ACTION_ICONS[action], this.x + x, y, ink(fg), bg)
    }
  }
}
