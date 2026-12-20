import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { clean } from "./agents-view"
import { accentColor, defaults, type Appearance } from "./chat-appearance"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { currentLocale, localeName, t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { activeSwatch, drawThemeSwatch, type ThemeSwatch } from "./theme-swatch"
import { fitGraphicText, popupFont, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

export type SettingsAction =
  | "close" | "language" | "theme" | "themePresets" | "themeColors" | "themeJson" | "agentTheme" | "agentIcon"
  | "accounts" | "provider" | "projects" | "layouts" | "font" | "dock" | "groupChats" | "showMachines" | "context" | "advanced"
  | "automaticUpdates" | "updateNow" | "welcome"

type Row = { action: Exclude<SettingsAction, "close">; icon: string; label: string; value?: string; swatch?: ThemeSwatch }
type Hit = { x: number; y: number; cells: number; height: number; index: number }

/** Some themes use one continuous surface for the project header and chat.
 * Use their sidebar panel in that case so the card stays distinct. */
export function settingsPanel(): string {
  const p = currentTheme().workspace
  const backdrop = p["chat.background"] ?? theme.bg
  const panel = (p.glass && p["composer.background"]) ?? p["header.background"] ?? theme.panel
  return panel === backdrop ? p["sidebar.background"] ?? theme.panel : panel
}

/** A launcher for the existing settings views. It never changes a preference itself. */
export class WorkspaceSettings extends Renderable {
  appearance: Appearance = defaults
  themeName = ""
  provider = ""
  projectsEnabled = true
  contextEnabled = true
  automaticUpdates?: boolean
  manualUpdateAvailable = false
  private readonly graphic: WorkspaceGraphic
  private selected = 0
  private first = 0
  private capacity = 1
  private step = 1
  private body = 0
  private hits: Hit[] = []
  private closeHovered = false

  constructor(ctx: RenderContext, private readonly dispatch: (a: SettingsAction) => void, images = false) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 60, height: 24, zIndex: 21, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const hit = (x: number, y: number) => this.hits.find(h => y >= h.y && y < h.y + h.height && x >= h.x && x < h.x + h.cells)?.index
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
    const rows: Row[] = []
    if (this.projectsEnabled) rows.push({
      action: "themeColors", icon: "◉", label: t("Theme Colors"),
      swatch: activeSwatch(currentTheme(), this.appearance.iconStyles?.mark ?? this.appearance.iconStyle, accentColor(this.appearance.accent)),
    })
    rows.push({ action: "theme", icon: "◐", label: t("Color Theme"), value: this.themeName })
    if (this.projectsEnabled) rows.push(
      { action: "themePresets", icon: "▦", label: t("Theme Presets") },
      { action: "agentIcon", icon: "✦", label: t("Create Icon with Agent") },
      { action: "accounts", icon: "◎", label: t("Provider Accounts") },
    )
    rows.push({ action: "provider", icon: "⚇", label: t("Agents"), value: this.provider })
    rows.push({ action: "language", icon: "⊕", label: t("Configure Display Language"), value: localeName(currentLocale()) })
    if (this.projectsEnabled) rows.push(
      { action: "projects", icon: "▱", label: t("Projects") },
      { action: "welcome", icon: "?", label: t("Getting Started"), value: "/welcome" },
      { action: "themeJson", icon: "{}", label: t("Theme JSON") },
      { action: "layouts", icon: "◫", label: t("Layouts") },
      { action: "font", icon: "Aa", label: t("Font"), value: this.appearance.fontFamily ?? "" },
      { action: "agentTheme", icon: "✧", label: t("Create Theme with Agent") },
      { action: "dock", icon: "▰", label: t("Dock"), value: this.appearance.toolbar === "dock" ? t("Enabled") : t("Disabled") },
      { action: "groupChats", icon: "⊞", label: t("Group Chats by Project"), value: this.appearance.groupChatsByProject ? t("Enabled") : t("Disabled") },
    )
    rows.push({ action: "showMachines", icon: "▣", label: t("Show Machines"), value: this.appearance.showMachines ? t("Enabled") : t("Disabled") })
    if (this.automaticUpdates !== undefined) {
      rows.push({ action: "automaticUpdates", icon: "↻", label: t("Automatic Updates"), value: this.automaticUpdates ? t("Enabled") : t("Disabled") })
      if (this.manualUpdateAvailable) rows.push({ action: "updateNow", icon: "↓", label: t("Update Now") })
    }
    if (this.contextEnabled) rows.push({ action: "context", icon: "◔", label: t("Context") })
    rows.push({ action: "advanced", icon: "⚙", label: t("Advanced Settings") })
    return rows
  }

  open(): void {
    this.selected = this.first = 0
    this.closeHovered = false
    this.hits = []
    this.visible = true
    this.requestRender()
  }

  /** Center the card and keep hit targets in the same cell coordinates. */
  place(columns: number, rows: number): { left: number; top: number; width: number; height: number } {
    const count = this.rows().length
    const width = Math.max(1, Math.min(60, columns >= 20 ? columns - 4 : columns))
    const available = Math.max(1, rows >= 12 ? rows - 2 : rows)
    // Keep full size icons and scroll the last rows on smaller displays.
    this.step = rows >= Math.min(24, 2 * count + 2) ? 2 : 1
    const height = this.step === 2 ? Math.min(rows, count * 2 + 4) : Math.min(available, count + 4)
    const left = Math.max(0, Math.floor((columns - width) / 2))
    const top = Math.max(0, Math.floor((rows - height) / 2))
    this.width = width
    this.height = height
    this.left = left
    this.top = top
    this.body = this.step === 2 ? Math.max(2, Math.min(3, height - count * 2)) : height >= count + 4 ? 3 : height >= 2 ? 1 : 0
    this.capacity = Math.max(1, Math.floor((height - this.body) / this.step))
    this.reveal(count)
    return { left, top, width, height }
  }

  private highlight(index?: number): void {
    if (index !== undefined && index >= 0 && index !== this.selected) return this.select(index, this.rows().length)
    const close = index === -1
    if (close === this.closeHovered) return
    this.closeHovered = close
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
    this.closeHovered = false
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
    const base = color(settingsPanel())
    const header = color(palette["composer.background"] ?? theme.input)
    const fg = color(palette["header.foreground"] ?? theme.bright)
    const dim = color(palette["header.branch"] ?? theme.dim)
    const accent = color(accentColor(this.appearance.accent))
    const activeBg = color(palette["chat.userBackground"] ?? theme.treeSelectedFocused)
    const activeFg = color(palette["chat.userForeground"] ?? theme.listSelectionFg)
    fill(buf, this.x, this.y, this.width, this.height, base)
    const margin = this.width >= 36 ? 2 : this.width >= 14 ? 1 : 0
    const pad = this.width >= 36 ? 2 : this.width >= 12 ? 1 : 0
    const start = this.x + margin
    const cells = this.width - 2 * margin
    if (this.body) {
      const tall = this.body >= 2
      const y = this.y + (tall ? 1 : 0)
      fill(buf, this.x, this.y, this.width, this.body, header)
      const right = start + cells - pad - 1
      const room = right - start - pad - 1
      const title = text(buf, start + pad, y, t("Settings"), room, fg, header, true)
      if (rows.length > this.capacity && room - title >= 5) {
        text(buf, start + pad + title + 2, y, `${this.selected + 1}/${rows.length}`, room - title - 2, dim, header)
      }
      const over = this.closeHovered
      const extra = tall ? pad : Math.min(pad, 1)
      this.hits.push({ x: right - extra, y: this.y, cells: 1 + extra * 2, height: this.body, index: -1 })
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
      const bg = selected ? activeBg : base
      const ink = selected ? activeFg : fg
      this.hits.push({ x: start, y, cells, height: this.step, index })
      if (selected) fill(buf, start, y, cells, 1, bg)
      let x = start + pad
      if (cells >= 21) {
        text(buf, x, y, row.icon, 2, selected ? accent : dim, bg)
        x += 4
      }
      let end = start + cells - pad
      if (cells >= 18) {
        if (selected) text(buf, end - 1, y, "›", 1, accent, bg)
        end -= 3
      }
      const available = Math.min(22, end - x - width(row.label) - 2)
      if (row.swatch && available >= 11) {
        end -= 11
        row.swatch.colors.forEach((ink, i) => text(buf, end + i * 3, y, "██", 2, color(ink), bg))
        end -= 2
      } else if (row.value && available > 0) {
        const value = fit(clean(row.value).replace(/\s+/g, " ").trim(), available)
        end -= width(value)
        text(buf, end, y, value, available, selected ? activeFg : dim, bg)
        end -= 2
      }
      text(buf, x, y, row.label, end - x, ink, bg, selected)
    }
    if (this.step === 2 && this.width >= 48) this.drawCard(rows)
    else this.graphic.hide()
  }

  private drawCard(rows: Row[]): void {
    const p = currentTheme().workspace
    const bg = settingsPanel()
    const fg = p["header.foreground"] ?? theme.bright
    const muted = p["header.branch"] ?? theme.dim
    const accent = accentColor(this.appearance.accent)
    const selected = p["chat.userBackground"] ?? theme.treeSelected
    const hover = p["sidebar.hoverBackground"] ?? theme.input
    const title = t("Settings")
    const key = JSON.stringify([currentTheme().type, title, rows, this.selected, this.closeHovered, this.first, bg, fg, muted, accent, selected, hover, p["chat.userForeground"], p.glass])
    this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      surfaceBox(ctx, 0, 0, w, h, 18, bg, p.glass)
      ctx.font = popupFont("title")
      ctx.fillStyle = fg
      const center = this.body * 9
      ctx.fillText(title, 26, center)
      surfaceBox(ctx, w - 58, center - 18, 36, 36, 18, hover, p.glass)
      settingsIcon(ctx, "close", w - 40, center, this.closeHovered ? accent : muted)
      for (const hit of this.hits) {
        const row = rows[hit.index]
        if (!row) continue
        const y = (hit.y - this.y + 1) * 18
        const active = hit.index === this.selected
        if (active) surfaceBox(ctx, 18, y - 17, w - 36, 34, 10, selected, p.glass)
        const ink = active ? accent : muted
        settingsIcon(ctx, row.action, 45, y, ink)
        settingsIcon(ctx, "next", w - 38, y, ink)
        ctx.textAlign = "left"
        ctx.font = popupFont("label", active)
        ctx.fillStyle = active ? p["chat.userForeground"] ?? fg : fg
        ctx.fillText(fitGraphicText(ctx, row.label, w - (row.value || row.swatch ? 280 : 140)), 72, y)
        if (row.swatch) drawThemeSwatch(ctx, row.swatch, w - 202, y - 16, 138, 32)
        else if (row.value) {
          ctx.font = popupFont("detail")
          ctx.fillStyle = muted
          ctx.textAlign = "right"
          ctx.fillText(fitGraphicText(ctx, clean(row.value), 140), w - 64, y)
        }
      }
    }, p["chat.background"] ?? theme.bg)
  }
}
