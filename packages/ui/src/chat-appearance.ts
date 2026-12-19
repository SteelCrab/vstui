import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { defaults, parseAppearance, type Appearance } from "./workspace-layout"

export { defaults, type Appearance } from "./workspace-layout"

export const APPEARANCE_KEY = "workbench.chatAppearance"
const colors = {
  coral: ["#ff906c", "#c74628"],
  blue: ["#7abaff", "#175dcc"],
  green: ["#69d7ad", "#067451"],
  violet: ["#c2a0ff", "#7337bf"],
  gold: ["#f1c461", "#966200"],
} as const

export function accentColor(name: string): string {
  const type = currentTheme().type
  if (type === "hc") return theme.accent
  if (/^#[\da-f]{6}$/i.test(name)) return name
  const pair = Object.hasOwn(colors, name) ? colors[name as keyof typeof colors] : colors.coral
  return pair[type === "light" ? 1 : 0]
}

/** Explicit user overrides follow the selected theme, including its live preview. */
export function appearance(value?: unknown): Appearance {
  const current = currentTheme()
  const user = parseAppearance(value)
  const inherited = { ...defaults, accent: current.workspace.accent ?? defaults.accent, ...current.appearance }
  const result = { ...inherited, ...user }
  if (inherited.iconStyles && user.iconStyles) result.iconStyles = { ...inherited.iconStyles, ...user.iconStyles }
  return result
}

type Command = "save" | "cancel" | "preview"
type Option = { label: string; value: string | number; swatch?: string }
const controls = ["iconSize", "toolbar", "accent", "chatWidth", "iconStyle"] as const
type Row = { key: typeof controls[number]; label: string; options: Option[] }
type Hit = { x: number; y: number; cells: number; row: number; index: number }

const sizes = (options: number[]) => options.map((value) => ({ value, label: String(value) }))
function rows(a: Appearance): Row[] {
  const palette = Object.keys(colors)
  if (!palette.includes(a.accent)) palette.push(a.accent)
  const widths = [64, 84, 104, 128]
  if (!widths.includes(a.chatWidth)) widths.push(a.chatWidth)
  return [
    { key: "iconSize", label: t("Icon Size"), options: sizes([2, 3, 4]).map(o => ({ ...o, label: o.label + "×" })) },
    { key: "toolbar", label: t("Position"), options: [
      { value: "top", label: "↑" }, { value: "center", label: "↕" }, { value: "bottom", label: "↓" },
    ] },
    { key: "accent", label: t("Accent Color"), options: palette.map(value => ({ value, label: "██", swatch: accentColor(value) })) },
    { key: "chatWidth", label: t("Chat Width"), options: sizes(widths.sort((a, b) => a - b)) },
    { key: "iconStyle", label: t("Icon Style"), options: [
      { value: "line", label: "○ A" }, { value: "solid", label: "● B" }, { value: "duo", label: "◉ C" },
      { value: "puppy", label: "⌒ D" }, { value: "cat", label: "△ E" }, { value: "folded", label: "◩ F" },
    ] },
  ]
}

/** A single draft drives the preview. Only Save writes to the user settings. */
export class AppearanceView extends Renderable {
  draft: Appearance | null = null
  private selected = 0
  private button = 2
  private hits: Hit[] = []
  private pending: Partial<Appearance> = {}

  constructor(ctx: RenderContext, private readonly dispatch: (cmd: Command) => void) {
    super(ctx, { visible: false, height: 7, flexShrink: 0 })
    this.onMouseDown = e => {
      if (e.button !== 0 || !this.draft) return
      const target = this.hits.find(h => h.y === e.y && e.x >= h.x && e.x < h.x + h.cells)
      if (!target) return
      this.selected = target.row
      if (target.row === 5) this.activate(target.index)
      else this.change(rows(this.draft)[target.row]!, target.index)
    }
  }

  open(current: Appearance, overrides?: unknown): void {
    this.pending = parseAppearance(overrides)
    this.selected = 0
    this.button = 2
    this.draft = { ...current }
  }

  /** Persist only edited values. Keep manual JSON settings when resetting the picker. */
  overrides(): Partial<Appearance> | null {
    return Object.keys(this.pending).length ? this.pending : null
  }

  private activate(index: number): void {
    if (index === 0) {
      for (const key of controls) delete this.pending[key]
      this.open(appearance(this.pending), this.pending)
      this.dispatch("preview")
    } else this.dispatch(index === 1 ? "cancel" : "save")
  }

  private change(row: Row, index: number): void {
    if (!this.draft) return
    const value = row.options[index]!.value
    if (value === appearance()[row.key]) delete this.pending[row.key]
    else this.pending = { ...this.pending, [row.key]: value }
    this.draft = { ...this.draft, [row.key]: value }
    this.dispatch("preview")
  }

  key(k: KeyInput): void {
    if (!this.draft) return
    if (k.name === "escape") return this.dispatch("cancel")
    if (k.name === "return" || k.name === "enter") return this.activate(this.selected === 5 ? this.button : 2)
    if (k.name === "up" || k.name === "down" || k.name === "tab") {
      const previous = k.name === "up" || (k.name === "tab" && k.shift)
      this.selected = (this.selected + (previous ? 5 : 1)) % 6
      return
    }
    if (k.name !== "left" && k.name !== "right") return
    const step = k.name === "left" ? -1 : 1
    if (this.selected === 5) {
      this.button = (this.button + step + 3) % 3
      return
    }
    const row = rows(this.draft)[this.selected]!
    const i = row.options.findIndex(o => o.value === this.draft![row.key])
    this.change(row, (i + step + row.options.length) % row.options.length)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const draft = this.draft
    if (!draft) return
    const w = Math.min(60, this.width)
    const left = this.x + Math.floor((this.width - w) / 2)
    const bg = color(theme.panel)
    const accent = color(accentColor(draft.accent))
    fill(buf, this.x, this.y, this.width, this.height, color(currentTheme().workspace["chat.background"] ?? theme.bg))
    fill(buf, left, this.y, w, this.height, bg)
    const gap = this.height >= 13 ? 2 : 1
    const line = (row: number) => this.y + (this.height >= 8 ? 1 : 0) + row * gap
    const button = (row: number, index: number, x: number, cells: number, label: string, selected: boolean, swatch?: string) => {
      const y = line(row)
      const back = selected ? color(theme.treeSelected) : bg
      const inset = cells >= 7 ? 1 : 0
      fill(buf, x + inset, y, cells - 2 * inset, 1, back)
      const ink = swatch ? color(swatch) : selected ? accent : color(theme.fg)
      const pad = Math.max(0, Math.floor((cells - width(label)) / 2))
      text(buf, x + pad, y, label, cells - pad, ink, back, selected)
      if (selected && swatch && pad) text(buf, x + Math.min(inset, pad - 1), y, "›", 1, color(theme.bright), back)
      this.hits.push({ row, index, x, y, cells })
      if (gap === 2) this.hits.push({ row, index, x, y: y + 1, cells })
    }
    rows(draft).forEach((row, i) => {
      const start = Math.min(22, Math.floor(w * 0.36))
      const cells = Math.floor((w - start) / row.options.length)
      const focus = i === this.selected
      text(buf, left + 1, line(i), (focus ? "› " : "  ") + row.label, start - 1, focus ? accent : color(theme.fg), bg, focus)
      row.options.forEach((o, j) => button(i, j, left + start + j * cells, cells, o.label, o.value === draft[row.key], o.swatch))
    })
    const cells = Math.floor(w / 3)
    const actions = [t("Default"), t("Cancel"), t("Save")]
    actions.forEach((label, j) => button(5, j, left + j * cells, cells, label, this.selected === 5 ? j === this.button : j === 2))
  }
}
