import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { clean } from "./agents-view"
import { accentColor, defaults, type Appearance } from "./chat-appearance"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { font, roundedBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

export type SettingsAction =
  | "close" | "customize" | "theme" | "themePresets" | "themeJson" | "agentIcon"
  | "accounts" | "provider" | "projects" | "editorSettings"

type Row = { action: Exclude<SettingsAction, "close">; icon: string; label: string; value?: string }
type Hit = { x: number; y: number; cells: number; index: number }

/** A launcher for the existing settings views. It never changes a preference itself. */
export class WorkspaceSettings extends Renderable {
  appearance: Appearance = defaults
  themeName = ""
  provider = ""
  projectsEnabled = true
  private readonly graphic: WorkspaceGraphic
  private selected = 0
  private first = 0
  private capacity = 1
  private step = 1
  private body = 0
  private hits: Hit[] = []
  private hover?: number

  constructor(ctx: RenderContext, private readonly dispatch: (a: SettingsAction) => void, images = false) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 60, height: 22, zIndex: 21, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const hit = (x: number, y: number) => this.hits.find(h => y >= h.y && y < h.y + (h.index === -1 ? 1 : this.step) && x >= h.x && x < h.x + h.cells)?.index
    this.onMouseDown = e => {
      if (!this.visible || e.button !== 0) return
      const index = hit(e.x, e.y)
      if (index !== undefined) this.activate(index)
    }
    this.onMouseMove = e => this.highlight(hit(e.x, e.y))
    this.onMouseOut = () => this.highlight(undefined)
    this.onMouseScroll = e => {
      const direction = e.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      const total = this.rows().length
      if (total <= this.capacity) return
      this.first = Math.max(0, Math.min(total - this.capacity, this.first + (direction === "up" ? -1 : 1)))
      this.select(Math.max(this.first, Math.min(this.selected, this.first + this.capacity - 1)), total)
    }
  }

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  private rows(): Row[] {
    const rows: Row[] = [
      { action: "customize", icon: "☷", label: t("Customize Chat"), value: "●" },
      { action: "theme", icon: "◐", label: t("Color Theme"), value: this.themeName },
    ]
    if (this.projectsEnabled) rows.push(
      { action: "themePresets", icon: "▦", label: t("Theme Presets") },
      { action: "agentIcon", icon: "✦", label: t("Create Icon with Agent") },
      { action: "accounts", icon: "◎", label: t("Provider Accounts") },
    )
    rows.push({ action: "provider", icon: "⚇", label: t("Agents"), value: this.provider })
    if (this.projectsEnabled) rows.push(
      { action: "projects", icon: "▱", label: t("Projects") },
      { action: "themeJson", icon: "{}", label: t("Theme JSON") },
    )
    rows.push({ action: "editorSettings", icon: "⚙", label: t("Open Settings") })
    return rows
  }

  open(): void {
    this.selected = this.first = 0
    this.hover = undefined
    this.hits = []
    this.visible = true
    this.requestRender()
  }

  /** The returned bounds also tell the workbench which terminal images to hide. */
  place(columns: number, rows: number): { left: number; top: number; width: number; height: number } {
    const count = this.rows().length
    const width = Math.max(1, Math.min(60, columns >= 20 ? columns - 4 : columns))
    const available = Math.max(1, rows >= 12 ? rows - 2 : rows)
    this.step = available >= 2 * count + 4 ? 2 : 1
    const height = Math.min(available, this.step === 2 ? count * 2 + 4 : count + 4)
    const left = Math.max(0, Math.floor((columns - width) / 2))
    const top = Math.max(0, Math.floor((rows - height) / 2))
    this.width = width
    this.height = height
    this.left = left
    this.top = top
    this.body = height >= count + 4 ? 3 : height >= 2 ? 1 : 0
    this.capacity = Math.max(1, Math.floor((height - this.body) / this.step))
    this.reveal(count)
    return { left, top, width, height }
  }

  private highlight(index?: number): void {
    if (this.hover === index) return
    this.hover = index
    this.requestRender()
  }

  private reveal(count: number): void {
    this.selected = Math.max(0, Math.min(count - 1, this.selected))
    this.first = Math.min(this.first, this.selected, count - this.capacity)
    this.first = Math.max(0, this.first, this.selected - this.capacity + 1)
  }

  private select(index: number, count: number): void {
    this.selected = index
    this.reveal(count)
    this.hover = undefined
    this.requestRender()
  }

  private activate(index: number): void {
    if (index === -1) return this.dispatch("close")
    const row = this.rows()[index]
    if (row) this.dispatch(row.action)
  }

  key(k: KeyInput): void {
    if (!this.visible || k.ctrl || k.meta || k.super || k.option) return
    const count = this.rows().length
    switch (k.name) {
      case "escape": return this.dispatch("close")
      case "return":
      case "enter": return this.activate(this.selected)
      case "home": return this.select(0, count)
      case "end": return this.select(count - 1, count)
      case "pageup": return this.select(this.selected - this.capacity, count)
      case "pagedown": return this.select(this.selected + this.capacity, count)
      case "up":
      case "down":
      case "tab": {
        const prev = k.name === "up" || (k.name === "tab" && k.shift)
        this.select((this.selected + (prev ? -1 : 1) + count) % count, count)
      }
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const rows = this.rows()
    const palette = currentTheme().workspace
    const base = color(palette["header.background"] ?? theme.panel)
    const header = color(palette["composer.background"] ?? theme.input)
    const fg = color(palette["header.foreground"] ?? theme.bright)
    const dim = color(palette["header.branch"] ?? theme.dim)
    const accent = color(accentColor(this.appearance.accent))
    const activeBg = color(palette["chat.userBackground"] ?? theme.treeSelectedFocused)
    const activeFg = color(palette["chat.userForeground"] ?? theme.listSelectionFg)
    const hoverBg = color(palette["sidebar.hoverBackground"] ?? theme.treeSelected)
    fill(buf, this.x, this.y, this.width, this.height, base)
    const margin = this.width >= 36 ? 2 : this.width >= 14 ? 1 : 0
    const pad = this.width >= 36 ? 2 : this.width >= 12 ? 1 : 0
    const start = this.x + margin
    const cells = this.width - 2 * margin
    if (this.body) {
      const tall = this.body >= 3
      const y = this.y + (tall ? 1 : 0)
      fill(buf, this.x, this.y, this.width, tall ? 3 : 1, header)
      const right = start + cells - pad - 1
      const room = right - start - pad - 1
      const title = text(buf, start + pad, y, t("Settings"), room, fg, header, true)
      if (rows.length > this.capacity && room - title >= 5) {
        text(buf, start + pad + title + 2, y, `${this.selected + 1}/${rows.length}`, room - title - 2, dim, header)
      }
      const over = this.hover === -1
      const extra = pad ? 1 : 0
      this.hits.push({ x: right - extra, y, cells: 1 + extra * 2, index: -1 })
      const back = over ? color(palette.border ?? theme.border) : header
      if (over) {
        fill(buf, right - extra, y, 1 + extra * 2, 1, back)
        if (room - title >= 14) text(buf, right - 6, y, "Esc", 3, dim, header)
      }
      text(buf, right, y, "×", 1, over ? fg : dim, back)
    }
    const count = Math.min(this.capacity, rows.length - this.first)
    for (let i = 0; i < count; i++) {
      const index = this.first + i
      const row = rows[index]!
      const y = this.y + this.body + i * this.step
      const selected = index === this.selected
      const hover = index === this.hover
      const bg = selected ? activeBg : hover ? hoverBg : base
      const ink = selected ? activeFg : fg
      this.hits.push({ x: start, y, cells, index })
      if (selected || hover) fill(buf, start, y, cells, 1, bg)
      let x = start + pad
      if (cells >= 21) {
        text(buf, x, y, row.icon, 2, selected || hover ? accent : dim, bg)
        x += 4
      }
      let end = start + cells - pad
      if (cells >= 18) {
        if (selected || hover) text(buf, end - 1, y, "›", 1, accent, bg)
        end -= 3
      }
      const available = Math.min(22, end - x - width(row.label) - 2)
      if (row.value && available > 0) {
        const value = fit(clean(row.value).replace(/\s+/g, " ").trim(), available)
        end -= width(value)
        text(buf, end, y, value, available, row.action === "customize" ? accent : selected ? activeFg : dim, bg)
        end -= 2
      }
      text(buf, x, y, row.label, end - x, ink, bg, selected)
    }
    if (this.step === 2 && this.width >= 48) this.drawCard(rows)
    else this.graphic.hide()
  }

  private drawCard(rows: Row[]): void {
    const p = currentTheme().workspace
    const bg = p["header.background"] ?? theme.panel
    const fg = p["header.foreground"] ?? theme.bright
    const muted = p["header.branch"] ?? theme.dim
    const accent = accentColor(this.appearance.accent)
    const selected = p["chat.userBackground"] ?? theme.treeSelected
    const hover = p["sidebar.hoverBackground"] ?? theme.input
    const title = t("Settings")
    const key = JSON.stringify([currentTheme().type, title, rows, this.selected, this.hover, this.first, bg, fg, muted, accent, selected, hover, p["chat.userForeground"]])
    this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      ctx.fillStyle = currentTheme().type === "light" ? "#eaedf4" : "#0c0d12"
      ctx.fillRect(0, 0, w, h)
      roundedBox(ctx, 0, 0, w, h, 18, bg)
      ctx.font = font(20, 700)
      ctx.fillStyle = fg
      ctx.fillText(title, 26, 28)
      roundedBox(ctx, w - 54, 13, 28, 28, 14, hover)
      settingsIcon(ctx, "close", w - 40, 27, this.hover === -1 ? accent : muted)
      for (const hit of this.hits) {
        const row = rows[hit.index]
        if (!row) continue
        const y = (hit.y - this.y + 1) * 18
        const active = hit.index === this.selected
        const over = hit.index === this.hover
        if (active || over) roundedBox(ctx, 18, y - 16, w - 36, 32, 10, active ? selected : hover)
        const ink = active || over ? accent : muted
        settingsIcon(ctx, row.action, 40, y, ink)
        settingsIcon(ctx, "next", w - 38, y, ink)
        ctx.textAlign = "left"
        ctx.font = font(15, active ? 650 : 500)
        ctx.fillStyle = active ? p["chat.userForeground"] ?? fg : fg
        ctx.fillText(row.label, 64, y, w - (row.value ? 270 : 130))
        if (row.action === "customize") roundedBox(ctx, w - 79, y - 7, 14, 14, 7, accent)
        else if (row.value) {
          ctx.font = font(14)
          ctx.fillStyle = muted
          ctx.textAlign = "right"
          ctx.fillText(fit(clean(row.value), 24), w - 64, y, 140)
        }
      }
    })
  }
}
