// The source control view in the sidebar: changes, staging and commit.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { ChangeKind, ScmChange, ScmRepo, ScmStatus } from "@vstui/protocol"
import { fill, text, width } from "./draw"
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
export function branchLabel(repo: ScmRepo, icon: string): string {
  const sync = repo.ahead || repo.behind ? ` ↓${repo.behind} ↑${repo.ahead}` : ""
  return `${icon} ${repo.branch}${sync}`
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

export class ScmView extends Renderable {
  hasFocus = false
  workspace = false

  private get colors() {
    return this.workspace ? currentTheme().workspace : {}
  }

  private get docked(): boolean {
    return this.workspace && this.height >= 12
  }

  private get listTop(): number {
    return this.docked ? 4 : 3
  }

  private get messageRow(): number {
    return this.docked ? this.height - 4 : 1
  }

  private get commitRow(): number {
    return this.docked ? this.height - 2 : 2
  }

  private scrollTop = 0
  /** Row under the mouse, or -1. */
  private hovered = -1
  /** The selection and status the scroll last followed. The wheel scrolls
   * freely until either changes. */
  private followed: { selected: number; status: ScmStatus | null } = { selected: -1, status: null }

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
      const row = e.y - this.y
      const hovered = row >= this.listTop ? this.scrollTop + row - this.listTop : -1
      if (hovered !== this.hovered) {
        this.hovered = hovered
        this.requestRender()
      }
    }
    this.onMouseOut = () => {
      this.hovered = -1
      this.requestRender()
    }
    this.onMouseScroll = (e) => {
      const rows = this.model.rows().length
      const step = e.scroll?.direction === "up" ? -3 : 3
      this.scrollTop = Math.max(0, Math.min(Math.max(0, rows - 1), this.scrollTop + step))
      this.requestRender()
    }
  }

  private click(row: number, x: number): void {
    const status = this.model.status
    if (!status) return
    if (!status.repo) {
      if (row === this.listTop && !status.gitMissing) this.events.init()
      return
    }
    if (row === this.messageRow) return this.events.focus()
    if (row === this.commitRow) return this.events.commit()
    if (row < this.listTop || (this.docked && row >= this.messageRow - 1)) return
    const index = this.scrollTop + row - this.listTop
    const target = this.model.rows()[index]
    if (!target) return
    const hit = this.actionCells(target).find((a) => a.x === x)
    if (hit) this.events.action(index, hit.action)
    else this.events.row(index)
  }

  /** Where a row's actions are, in cells from the view's left edge: right-
   * aligned before the count or letter. Clickable on every row. */
  private actionCells(row: ScmRow): { action: ScmAction; x: number }[] {
    const actions = this.model.actions(row)
    const tailX = this.width - 2 - width(this.tail(row))
    return actions.map((action, i) => ({ action, x: tailX - (actions.length - i) * 2 }))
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
    if (this.docked) {
      text(buf, this.x + 2, this.y + 1, "Git", w - 3, color(palette["git.header"] ?? (this.hasFocus ? palette.accent ?? theme.accent : theme.bright)), bg, true)
      if (status?.repo) text(buf, this.x + 7, this.y + 1, branchLabel(status.repo, "⑂"), w - 8, color(palette["git.branch"] ?? theme.dim), bg)
      text(buf, this.x + 1, this.y + 2, "─".repeat(w - 2), w - 2, color(palette["git.border"] ?? palette.border ?? theme.border), bg)
    } else {
      fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
      text(buf, this.x + 1, this.y, upper(t("Source Control")), w - 1, color(theme.fg), bg, true)
    }
    if (!status) return
    if (!status.repo) {
      const line = status.gitMissing ? t("Git was not found.") : t("No git repository.")
      text(buf, this.x + 1, this.y + this.listTop - 1, line, w - 1, color(palette["git.foreground"] ?? theme.dim), bg)
      if (!status.gitMissing) this.drawButton(buf, this.listTop, t("Initialize Repository"), w)
      return
    }
    this.drawMessage(buf, w)
    this.drawButton(buf, this.commitRow, `✓ ${t("Commit")}`, w)
    const rows = this.model.rows()
    if (rows.length === 0) text(buf, this.x + 1, this.y + this.listTop, t("No changes"), w - 1, color(palette["git.foreground"] ?? theme.dim), bg)
    else this.drawRows(buf, rows, w)
  }

  private drawMessage(buf: OptimizedBuffer, w: number): void {
    const y = this.y + this.messageRow
    const focused = this.hasFocus && this.model.field === "message"
    const fieldBg = color(this.colors["git.inputBackground"] ?? (focused ? theme.inputFocused : theme.input))
    fill(buf, this.x + 1, y, w - 2, 1, fieldBg)
    const view = this.model.message.view(w - 3)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(this.colors["git.inputForeground"] ?? theme.bright), fieldBg)
    else text(buf, this.x + 1, y, t("Message (Enter to commit)"), w - 2, color(this.colors["git.placeholder"] ?? theme.faint), fieldBg)
    if (focused) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }

  private drawButton(buf: OptimizedBuffer, row: number, label: string, w: number): void {
    const y = this.y + row
    const buttonBg = color(this.colors["git.buttonBackground"] ?? (this.docked ? theme.treeSelected : theme.button))
    fill(buf, this.x + 1, y, w - 2, 1, buttonBg)
    const x = this.x + 1 + Math.max(0, Math.floor((w - 2 - width(label)) / 2))
    text(buf, x, y, label, w - 2, color(this.colors["git.buttonForeground"] ?? (this.docked ? theme.bright : theme.buttonFg)), buttonBg)
  }

  private drawRows(buf: OptimizedBuffer, rows: ScmRow[], w: number): void {
    const visible = Math.max(0, this.height - this.listTop - (this.docked ? 5 : 0))
    const selected = this.model.selected
    if (selected !== this.followed.selected || this.model.status !== this.followed.status) {
      this.followed = { selected, status: this.model.status }
      if (selected < this.scrollTop) this.scrollTop = selected
      if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - visible)))
    const focused = this.hasFocus && this.model.field === "list"
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + this.listTop + i
      const isSelected = index === selected
      const rowBg = isSelected
        ? color(this.colors["git.selectionBackground"] ?? (focused ? theme.treeSelectedFocused : theme.treeSelected))
        : color(this.colors["git.background"] ?? theme.panel)
      fill(buf, this.x, y, w, 1, rowBg)
      this.drawRow(buf, y, w, row, rowBg, isSelected || index === this.hovered, focused && isSelected)
    }
  }

  private drawRow(buf: OptimizedBuffer, y: number, w: number, row: ScmRow, bg: RGBA, showActions: boolean, selected: boolean): void {
    const ink = (hex: string) => selected && this.colors["git.selectionForeground"]
      ? color(this.colors["git.selectionForeground"])
      : rowFg(selected, this.colors["git.foreground"] ?? hex)
    const tail = this.tail(row)
    const cells = this.actionCells(row)
    // The name may use the cells up to the actions, or up to the tail.
    const room = (showActions && cells[0] ? cells[0].x : w - 1 - width(tail)) - 1
    if (row.kind === "group") {
      text(buf, this.x + 1, y, `${row.collapsed ? "▸" : "▾"} ${groupTitle(row.group)}`, room - 1, ink(theme.fg), bg, true)
      buf.drawText(tail, this.x + w - 1 - width(tail), y, ink(theme.fg), bg)
    } else {
      const path = row.change.path.normalize("NFC")
      const slash = path.lastIndexOf("/")
      const fg = ink(changeColor(row.change.kind))
      let x = this.x + 3
      x += text(buf, x, y, path.slice(slash + 1), room - 3, fg, bg)
      if (slash >= 0 && x - this.x + 1 < room) text(buf, x + 1, y, path.slice(0, slash), room - (x - this.x) - 1, ink(theme.dim), bg)
      buf.drawText(tail, this.x + w - 1 - width(tail), y, fg, bg)
    }
    if (showActions) for (const { action, x } of cells) buf.drawText(ACTION_ICONS[action], this.x + x, y, ink(theme.bright), bg)
  }
}
