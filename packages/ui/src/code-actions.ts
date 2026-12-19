// The code action menu (Quick Fix, Refactor..., Source Action...): the
// actions for the cursor in groups, as VS Code's, in a box at the cursor.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { CodeActionItem } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import { LIGHT_BULB } from "./editor-view"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { color, theme } from "./theme"

/** The most rows the menu shows at once. */
export const CODE_ACTION_ROWS = 12
export const CODE_ACTION_WIDTH = 60

/** VS Code's groups of the menu, in order: an action goes in the first
 * whose kind holds its kind; `""` takes the rest. */
const GROUPS: { kind: string; title: () => string; icon: "bulb" | "wrench" | "file" }[] = [
  { kind: "quickfix", title: () => t("Quick Fix"), icon: "bulb" },
  { kind: "refactor.extract", title: () => t("Extract"), icon: "wrench" },
  { kind: "refactor.inline", title: () => t("Inline"), icon: "wrench" },
  { kind: "refactor.rewrite", title: () => t("Rewrite"), icon: "wrench" },
  { kind: "refactor.move", title: () => t("Move"), icon: "wrench" },
  { kind: "refactor.surround", title: () => t("Surround With"), icon: "wrench" },
  { kind: "source", title: () => t("Source Action"), icon: "file" },
  { kind: "", title: () => t("More Actions..."), icon: "bulb" },
]

/** Whether `kind` is `parent` or under it, as `refactor.extract` is under `refactor`. */
export function kindIn(kind: string | undefined, parent: string): boolean {
  if (parent === "") return true
  return !!kind && (kind === parent || kind.startsWith(`${parent}.`))
}

export type MenuRow =
  | { kind: "header"; label: string }
  | { kind: "action"; index: number; action: CodeActionItem; icon: "bulb" | "autofix" | "wrench" | "file" }

/** The rows of the menu: each group under its header, preferred actions
 * first in their group, otherwise in the order they came. */
export function menuRows(actions: CodeActionItem[]): MenuRow[] {
  const groups = GROUPS.map((g) => ({ ...g, items: [] as number[] }))
  actions.forEach((action, index) => {
    const group = groups.find((g) => kindIn(action.kind, g.kind))!
    group.items.push(index)
  })
  const rows: MenuRow[] = []
  for (const group of groups) {
    if (group.items.length === 0) continue
    const items = [...group.items].sort((a, b) => Number(actions[b]!.preferred) - Number(actions[a]!.preferred) || a - b)
    rows.push({ kind: "header", label: group.title() })
    for (const index of items) {
      const action = actions[index]!
      const icon = group.icon === "bulb" && action.preferred ? "autofix" : group.icon
      rows.push({ kind: "action", index, action, icon })
    }
  }
  return rows
}

/** The actions the light bulb stands for: those that can be applied and
 * will show up under Quick Fix. */
export function bulbActions(actions: CodeActionItem[]): CodeActionItem[] {
  return actions.filter((a) => !a.disabled && !kindIn(a.kind, "source") && !kindIn(a.kind, "refactor"))
}

export type CodeActionIntent = "apply" | "close" | "moved"

export class CodeActionMenuModel {
  open = false
  bufferId = -1
  rows: MenuRow[] = []
  /** Index into `rows`: always an action row. */
  selected = 0
  /** The screen cell of the text area it opened at. */
  anchor = { row: 0, col: 0 }

  show(bufferId: number, actions: CodeActionItem[], anchor: { row: number; col: number }): void {
    this.bufferId = bufferId
    this.rows = menuRows(actions)
    this.anchor = anchor
    this.open = this.rows.length > 0
    // The first preferred action that can be applied, else the first that can.
    const first = (pick: (a: CodeActionItem) => boolean) => this.rows.findIndex((r) => r.kind === "action" && pick(r.action))
    const preferred = first((a) => a.preferred && !a.disabled)
    const enabled = first((a) => !a.disabled)
    this.selected = preferred >= 0 ? preferred : enabled >= 0 ? enabled : Math.max(0, first(() => true))
  }

  close(): void {
    this.open = false
    this.rows = []
  }

  /** The selected action: its index in the list given to `show`. */
  current(): { index: number; action: CodeActionItem } | null {
    const row = this.rows[this.selected]
    return row?.kind === "action" ? { index: row.index, action: row.action } : null
  }

  /** Selects the action row `row`, as a click does. */
  select(row: number): boolean {
    if (this.rows[row]?.kind !== "action") return false
    this.selected = row
    return true
  }

  key(k: KeyInput): CodeActionIntent | null {
    if (!this.open) return null
    switch (k.name) {
      case "escape":
        this.close()
        return "close"
      case "return":
      case "enter":
        return this.current()?.action.disabled ? "moved" : "apply"
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        return this.move(-CODE_ACTION_ROWS)
      case "pagedown":
        return this.move(CODE_ACTION_ROWS)
      case "home":
        return this.move(-Infinity)
      case "end":
        return this.move(Infinity)
    }
    // The menu takes every key: typing does not reach the editor (VS Code).
    return "moved"
  }

  /** Moves among the action rows; Up and Down wrap at the ends. */
  private move(delta: number): CodeActionIntent {
    const actions = this.rows.flatMap((r, i) => (r.kind === "action" ? [i] : []))
    if (actions.length === 0) return "moved"
    const at = Math.max(0, actions.indexOf(this.selected))
    let next: number
    if (Math.abs(delta) === 1) next = (at + delta + actions.length) % actions.length
    else next = Math.max(0, Math.min(actions.length - 1, delta === Infinity ? actions.length - 1 : delta === -Infinity ? 0 : at + delta))
    this.selected = actions[next]!
    return "moved"
  }
}

/** The icon of a row: codicons with a Nerd Font, else one-cell symbols. */
function rowIcon(icon: "bulb" | "autofix" | "wrench" | "file", nerd: boolean): string {
  if (nerd) return { bulb: LIGHT_BULB.nerd, autofix: LIGHT_BULB.nerdAutoFix, wrench: "\u{eb65}", file: "\u{eb60}" }[icon]
  return { bulb: LIGHT_BULB.unicode, autofix: LIGHT_BULB.unicodeAutoFix, wrench: "»", file: "≡" }[icon]
}

export class CodeActionMenuWidget extends Renderable {
  private scrollTop = 0
  nerd = true

  constructor(
    ctx: RenderContext,
    private readonly model: CodeActionMenuModel,
    events: { apply: (row: number) => void },
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: CODE_ACTION_WIDTH, height: 3, zIndex: 17, visible: false })
    this.onMouseDown = (e) => {
      const row = this.scrollTop + e.y - this.y
      if (e.y > this.y && e.y < this.y + this.height - 1 - (this.reason() ? 1 : 0)) events.apply(row - 1)
    }
  }

  /** Why the selected action cannot be applied, shown under the list. */
  private reason(): string {
    return this.model.current()?.action.disabled ?? ""
  }

  /** Places the menu for an anchor at screen cell (x, y) in `room`: below
   * it when it fits there, else above. */
  place(x: number, y: number, room: { x: number; y: number; width: number; height: number }): void {
    const widest = Math.max(16, ...this.model.rows.map((r) => (r.kind === "header" ? width(r.label) : width(r.action.title) + 2)))
    const w = Math.max(20, Math.min(CODE_ACTION_WIDTH, widest + 4, room.width))
    const want = Math.min(CODE_ACTION_ROWS, this.model.rows.length) + (this.reason() ? 1 : 0) + 2
    const below = room.y + room.height - y - 1
    const above = y - room.y
    const down = below >= want || below >= above
    const h = Math.max(3, Math.min(want, down ? below : above))
    this.width = w
    this.height = h
    this.left = Math.max(room.x, Math.min(x, room.x + room.width - w))
    this.top = down ? y + 1 : y - h
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.suggestBg)
    const border = color(theme.suggestBorder)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const inner = this.width - 2
    buf.drawText(`╭${"─".repeat(inner)}╮`, this.x, this.y, border, bg)
    buf.drawText(`╰${"─".repeat(inner)}╯`, this.x, this.y + this.height - 1, border, bg)
    const reason = this.reason()
    const visible = this.height - 2 - (reason ? 1 : 0)
    const { rows, selected } = this.model
    if (selected < this.scrollTop) this.scrollTop = Math.max(0, selected - 1)
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    for (let i = 0; i < this.height - 2; i++) {
      const y = this.y + 1 + i
      buf.drawText("│", this.x, y, border, bg)
      buf.drawText("│", this.x + this.width - 1, y, border, bg)
    }
    for (let i = 0; i < visible; i++) {
      const row = rows[this.scrollTop + i]
      if (!row) break
      const y = this.y + 1 + i
      if (row.kind === "header") {
        text(buf, this.x + 1, y, row.label, inner, color(theme.dim), bg, true)
        continue
      }
      const isSelected = this.scrollTop + i === selected
      const rowBg = color(isSelected ? theme.suggestSelectedBg : theme.suggestBg)
      const fg = row.action.disabled ? theme.dim : isSelected ? theme.suggestSelectedFg : theme.suggestFg
      fill(buf, this.x + 1, y, inner, 1, rowBg)
      const iconColor = row.action.disabled ? theme.dim : row.icon === "autofix" ? theme.lightBulbAutoFix : row.icon === "bulb" ? theme.lightBulb : theme.fg
      buf.drawText(rowIcon(row.icon, this.nerd), this.x + 2, y, color(iconColor), rowBg)
      text(buf, this.x + 4, y, row.action.title, inner - 4, color(fg), rowBg)
    }
    if (reason) text(buf, this.x + 1, this.y + this.height - 2, reason, inner, color(theme.dim), bg)
  }
}
