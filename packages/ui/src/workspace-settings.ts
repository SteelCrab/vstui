import type { SKRSContext2D } from "@napi-rs/canvas"
import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import { clean } from "./agents-view"
import { accentColor, defaults, type Appearance } from "./chat-appearance"
import { chars, fill, fit, text, width } from "./draw"
import { isPrintable, type KeyInput } from "./keymap"
import { currentLocale, localeName, t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { activeSwatch, drawThemeSwatch, type ThemeSwatch } from "./theme-swatch"
import { fitGraphicText, popupFont, roundedBox, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

export type SettingsAction =
  | "close" | "language" | "theme" | "themePresets" | "themeColors" | "themeJson" | "agentTheme" | "agentIcon"
  | "accounts" | "provider" | "projects" | "layouts" | "font" | "dock" | "groupChats" | "showMachines" | "advanced"
  | "automaticUpdates" | "updateNow" | "welcome"

type Group = "appearance" | "agents" | "workspace" | "general"
const GROUPS: readonly Group[] = ["appearance", "agents", "workspace", "general"]
/** The sidebar's symbols: a cell symbol and a drawn icon. */
const GROUP_ICONS: Record<Group, { cell: string; icon: "theme" | "provider" | "projects" | "gear" }> = {
  appearance: { cell: "◐", icon: "theme" },
  agents: { cell: "⚇", icon: "provider" },
  workspace: { cell: "▱", icon: "projects" },
  general: { cell: "⚙", icon: "gear" },
}
/** The sidebar's cells, when the card is wide enough for one. */
const SIDE = 24

type Row = {
  action: Exclude<SettingsAction, "close">; group: Group; icon: string; label: string
  value?: string; swatch?: ThemeSwatch
  /** An on/off preference. The row changes it in place and shows a switch. */
  on?: boolean
}
/** A list line is a section title (one cell) or a row (`step` cells). */
type Line = { kind: "group"; group: Group } | { kind: "row"; index: number }
type Shown = { line: Line; y: number }
type Target = { kind: "row"; index: number } | { kind: "group"; group: Group } | { kind: "close" }
type Hit = { x: number; y: number; cells: number; height: number; target: Target }
type Pane = "groups" | "rows"

function groupTitle(group: Group): string {
  switch (group) {
    case "appearance": return t("Appearance")
    case "agents": return t("Agents")
    case "workspace": return t("Workspace")
    case "general": return t("General")
  }
}

function groupsOf(rows: Row[]): Group[] {
  return GROUPS.filter(group => rows.some(row => row.group === group))
}

/** Some themes use one continuous surface for the project header and chat.
 * Use their sidebar panel in that case so the card stays distinct. */
export function settingsPanel(): string {
  const p = currentTheme().workspace
  const backdrop = p["chat.background"] ?? theme.bg
  const panel = (p.glass && p["composer.background"]) ?? p["header.background"] ?? theme.panel
  return panel === backdrop ? p["sidebar.background"] ?? theme.panel : panel
}

/** A launcher for the existing settings views. A wide card lists its sections
 * in a sidebar and the rows of one section beside it; a narrow card lists all
 * rows under section titles. Typing searches every section. Only the on/off
 * rows change a preference, through `dispatch`. */
export class WorkspaceSettings extends Renderable {
  appearance: Appearance = defaults
  themeName = ""
  provider = ""
  projectsEnabled = true
  automaticUpdates?: boolean
  manualUpdateAvailable = false
  private readonly graphic: WorkspaceGraphic
  private query = ""
  /** The section beside the sidebar. */
  private group: Group = "appearance"
  private pane: Pane = "rows"
  /** The sidebar's cells; 0 without a sidebar. */
  private side = 0
  private selected = 0
  /** The first list line in view. */
  private first = 0
  /** Cells for the list below the title. */
  private room = 1
  private step = 1
  private body = 0
  private hits: Hit[] = []
  private shown: Shown[] = []
  private tabs: { group: Group; y: number }[] = []
  private closeHovered = false
  private hoverGroup?: Group
  /** The terminal size of the last `place`, to fit the card to a search. */
  private screen = { columns: 0, rows: 0 }

  constructor(ctx: RenderContext, private readonly dispatch: (a: SettingsAction) => void, images = false) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 60, height: 24, zIndex: 21, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const hit = (x: number, y: number) => this.hits.find(h => y >= h.y && y < h.y + h.height && x >= h.x && x < h.x + h.cells)?.target
    this.onMouseDown = e => {
      if (!this.visible || e.button !== 0) return
      const target = hit(e.x, e.y)
      if (target?.kind === "close") return this.dispatch("close")
      if (target?.kind === "group") return this.show(target.group, "groups")
      if (target?.kind === "row") {
        this.pane = "rows"
        this.activate(target.index)
      }
    }
    this.onMouseMove = e => this.highlight(hit(e.x, e.y))
    this.onMouseOut = () => this.highlight(undefined)
    this.onMouseScroll = e => {
      const direction = e.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      const lines = this.lines(this.rows())
      const first = Math.max(0, Math.min(this.lastFirst(lines), this.first + (direction === "up" ? -1 : 1)))
      if (first === this.first) return
      this.first = first
      // Keep the selection on a row in view, as a list does.
      const rows = this.inView(lines)
      if (rows.length && !rows.includes(this.selected)) this.selected = this.selected < rows[0]! ? rows[0]! : rows.at(-1)!
      this.requestRender()
    }
  }

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  /** Every row for this session, in section order. */
  private all(): Row[] {
    const local = this.projectsEnabled
    const a = this.appearance
    const onOff = (on: boolean) => ({ on, value: on ? t("Enabled") : t("Disabled") })
    const updates = this.automaticUpdates
    const rows: (Row | false)[] = [
      local && {
        group: "appearance", action: "themeColors", icon: "◉", label: t("Theme Colors"),
        swatch: activeSwatch(currentTheme(), a.iconStyles?.mark ?? a.iconStyle, accentColor(a.accent)),
      },
      { group: "appearance", action: "theme", icon: "◐", label: t("Color Theme"), value: this.themeName },
      local && { group: "appearance", action: "themePresets", icon: "▦", label: t("Theme Presets") },
      local && { group: "appearance", action: "font", icon: "Aa", label: t("Font"), value: a.fontFamily ?? "" },
      local && { group: "appearance", action: "dock", icon: "▰", label: t("Dock"), value: a.toolbar === "dock" ? t("Enabled") : t("Disabled") },
      local && { group: "appearance", action: "themeJson", icon: "{}", label: t("Theme JSON") },
      { group: "agents", action: "provider", icon: "⚇", label: t("Agents"), value: this.provider },
      local && { group: "agents", action: "accounts", icon: "◎", label: t("Provider Accounts") },
      local && { group: "agents", action: "agentTheme", icon: "✧", label: t("Create Theme with Agent") },
      local && { group: "agents", action: "agentIcon", icon: "✦", label: t("Create Icon with Agent") },
      local && { group: "workspace", action: "projects", icon: "▱", label: t("Projects") },
      local && { group: "workspace", action: "layouts", icon: "◫", label: t("Layouts") },
      local && { group: "workspace", action: "groupChats", icon: "⊞", label: t("Group Chats by Project"), ...onOff(!!a.groupChatsByProject) },
      { group: "workspace", action: "showMachines", icon: "▣", label: t("Show Machines"), ...onOff(!!a.showMachines) },
      { group: "general", action: "language", icon: "⊕", label: t("Configure Display Language"), value: localeName(currentLocale()) },
      updates !== undefined && { group: "general", action: "automaticUpdates", icon: "↻", label: t("Automatic Updates"), ...onOff(updates) },
      updates !== undefined && this.manualUpdateAvailable && { group: "general", action: "updateNow", icon: "↓", label: t("Update Now") },
      local && { group: "general", action: "welcome", icon: "?", label: t("Getting Started"), value: "/welcome" },
      { group: "general", action: "advanced", icon: "⚙", label: t("Advanced Settings") },
    ]
    return rows.filter(row => row !== false)
  }

  /** The rows of the list: the search results from every section, else the
   * section beside the sidebar, else all rows. */
  private rows(): Row[] {
    const rows = this.all()
    const query = this.query.trim().toLocaleLowerCase()
    if (query) {
      return rows.filter(row => row.label.toLocaleLowerCase().includes(query) || groupTitle(row.group).toLocaleLowerCase().includes(query))
    }
    return this.side ? rows.filter(row => row.group === this.group) : rows
  }

  private lines(rows: Row[]): Line[] {
    const lines: Line[] = []
    rows.forEach((row, index) => {
      if (rows[index - 1]?.group !== row.group) lines.push({ kind: "group", group: row.group })
      lines.push({ kind: "row", index })
    })
    return lines
  }

  private cells(lines: Line[], from: number, to = lines.length): number {
    let total = 0
    for (let i = from; i < to; i++) total += lines[i]!.kind === "group" ? 1 : this.step
    return total
  }

  /** The first line that still fills the list to its last line. */
  private lastFirst(lines: Line[]): number {
    let first = lines.length
    while (first > 0 && this.cells(lines, first - 1) <= this.room) first--
    return Math.min(first, Math.max(0, lines.length - 1))
  }

  /** The row indexes that fit from `first`. */
  private inView(lines: Line[]): number[] {
    const rows: number[] = []
    let used = 0
    for (let i = this.first; i < lines.length; i++) {
      const line = lines[i]!
      used += line.kind === "group" ? 1 : this.step
      if (used > this.room) break
      if (line.kind === "row") rows.push(line.index)
    }
    return rows
  }

  /** The list has the keyboard: always, except when the sidebar has it. */
  private get listFocused(): boolean {
    return !this.side || !!this.query || this.pane === "rows"
  }

  open(): void {
    this.query = ""
    this.group = groupsOf(this.all())[0] ?? "appearance"
    this.pane = "rows"
    this.selected = this.first = 0
    this.closeHovered = false
    this.hoverGroup = undefined
    this.hits = []
    this.shown = []
    this.tabs = []
    this.visible = true
    if (this.screen.rows) this.place(this.screen.columns, this.screen.rows)
    this.requestRender()
  }

  /** Center the card and keep hit targets in the same cell coordinates. The
   * card's size never follows the section shown, and its top never follows a
   * search, so the search field stays put. */
  place(columns: number, rows: number): { left: number; top: number; width: number; height: number } {
    this.screen = { columns, rows }
    const all = this.all()
    const groups = groupsOf(all)
    if (!groups.includes(this.group)) this.group = groups[0] ?? "appearance"
    const split = columns >= 76 && rows >= 12 && groups.length > 1
    if (split !== this.side > 0) {
      // Keep the selected row when the sidebar comes or goes: show its section.
      const kept = this.rows()[this.selected]
      this.side = split ? SIDE : 0
      if (kept && split && !this.query) this.group = kept.group
      this.selected = Math.max(0, this.rows().findIndex(row => row.action === kept?.action))
    }
    const width = split ? Math.min(88, columns - 4) : Math.max(1, Math.min(60, columns >= 20 ? columns - 4 : columns))
    const available = Math.max(1, rows >= 12 ? rows - 2 : rows)
    const longest = Math.max(...groups.map(group => all.filter(row => row.group === group).length))
    // Beside the sidebar, the longest section with its title; else every row and title.
    const full = (step: number) => split ? Math.max(longest * step + 1, groups.length * step) : all.length * step + groups.length
    // Keep full size icons and scroll the last rows on smaller displays.
    this.step = rows >= Math.min(24, full(2) + 2) ? 2 : 1
    const most = Math.min(this.step === 2 ? rows : available, full(this.step) + 4)
    const left = Math.max(0, Math.floor((columns - width) / 2))
    const top = Math.max(0, Math.floor((rows - most) / 2))
    this.body = this.step === 2 ? Math.max(2, Math.min(3, most - full(2))) : most >= full(1) + 4 ? 3 : most >= 2 ? 1 : 0
    // A graphic row needs both of its cells inside the rounded card.
    const bottom = this.step === 2 ? 1 : 0
    const found = !split && this.query ? Math.max(this.step, this.cells(this.lines(this.rows()), 0)) : full(this.step)
    const height = Math.min(most, this.body + found + bottom + (this.step === 2 ? 0 : 1))
    this.width = width
    this.height = height
    this.left = left
    this.top = top
    this.room = Math.max(1, height - this.body - bottom)
    this.reveal()
    return { left, top, width, height }
  }

  private highlight(target?: Target): void {
    if (target?.kind === "row" && (target.index !== this.selected || !this.listFocused)) {
      this.pane = "rows"
      this.hoverGroup = undefined
      return this.select(target.index)
    }
    const close = target?.kind === "close"
    const group = target?.kind === "group" ? target.group : undefined
    if (close === this.closeHovered && group === this.hoverGroup) return
    this.closeHovered = close
    this.hoverGroup = group
    this.requestRender()
  }

  /** Scroll so the selected row, and the title of its section when it is the
   * first row there, are in view. */
  private reveal(): void {
    const rows = this.rows()
    const lines = this.lines(rows)
    this.selected = Math.max(0, Math.min(rows.length - 1, this.selected))
    const at = lines.findIndex(line => line.kind === "row" && line.index === this.selected)
    if (at < 0) {
      this.first = 0
      return
    }
    const top = lines[at - 1]?.kind === "group" ? at - 1 : at
    this.first = Math.min(this.first, top, this.lastFirst(lines))
    while (this.first < at && this.cells(lines, this.first, at + 1) > this.room) this.first++
  }

  private select(index: number): void {
    this.selected = index
    this.reveal()
    this.closeHovered = false
    this.requestRender()
  }

  private refit(): void {
    if (this.screen.rows) this.place(this.screen.columns, this.screen.rows)
    else this.reveal()
    this.requestRender()
  }

  private search(query: string): void {
    this.query = query
    if (query) this.pane = "rows"
    this.selected = this.first = 0
    this.refit()
  }

  /** Show a section beside the sidebar. This ends a search. */
  private show(group: Group, pane: Pane): void {
    this.group = group
    this.pane = pane
    this.query = ""
    this.selected = this.first = 0
    this.refit()
  }

  private activate(index: number): void {
    const row = this.rows()[index]
    if (row) this.dispatch(row.action)
  }

  key(k: KeyInput): void {
    if (!this.visible || k.ctrl || k.meta || k.super || k.option) return
    if (k.name === "escape") return this.dispatch("close")
    if (k.name === "backspace") return this.search(chars(this.query).slice(0, -1).join(""))
    if (this.side && !this.query) {
      switch (k.name) {
        case "left": return this.show(this.group, "groups")
        case "right": return this.show(this.group, "rows")
        case "tab": {
          this.pane = this.pane === "rows" ? "groups" : "rows"
          return this.requestRender()
        }
      }
      if (this.pane === "groups") {
        const groups = groupsOf(this.all())
        const at = groups.indexOf(this.group)
        switch (k.name) {
          case "up": return this.show(groups[(at - 1 + groups.length) % groups.length]!, "groups")
          case "down": return this.show(groups[(at + 1) % groups.length]!, "groups")
          case "home": return this.show(groups[0]!, "groups")
          case "end": return this.show(groups.at(-1)!, "groups")
          case "return":
          case "enter":
          case "space": return this.show(this.group, "rows")
        }
      }
    }
    const count = this.rows().length
    switch (k.name) {
      case "return":
      case "enter": return this.activate(this.selected)
      case "space": return this.query ? this.search(this.query + " ") : this.activate(this.selected)
    }
    if (count) switch (k.name) {
      case "home": return this.select(0)
      case "end": return this.select(count - 1)
      case "pageup": return this.select(Math.max(0, this.selected - this.inView(this.lines(this.rows())).length))
      case "pagedown": return this.select(Math.min(count - 1, this.selected + this.inView(this.lines(this.rows())).length))
      case "up":
      case "down":
      case "tab": {
        const prev = k.name === "up" || (k.name === "tab" && k.shift)
        return this.select((this.selected + (prev ? -1 : 1) + count) % count)
      }
    }
    if (k.name !== "tab" && isPrintable(k.sequence)) this.search(this.query + k.sequence)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    this.shown = []
    this.tabs = []
    const rows = this.rows()
    const lines = this.lines(rows)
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
    if (this.body) {
      const start = this.x + margin
      const cells = this.width - 2 * margin
      const tall = this.body >= 2
      const y = this.y + (tall ? 1 : 0)
      fill(buf, this.x, this.y, this.width, this.body, header)
      const right = start + cells - pad - 1
      const room = right - start - pad - 1
      const over = this.closeHovered
      const hint = over && room >= 24 ? 6 : 0
      // While a search runs, the field takes the title's place on a narrow card.
      const title = this.query && room < 30 ? 0 : text(buf, start + pad, y, t("Settings"), room, fg, header, true)
      const field = room - title - (title ? 2 : 0) - hint
      if (field >= 6) {
        const query = this.query ? "⌕ " + this.query + "▏" : "⌕ " + t("Search")
        const shown = this.query ? tail(query, field) : fit(query, field)
        text(buf, start + pad + title + (title ? 2 : 0), y, shown, field, this.query ? fg : dim, header)
      }
      const extra = tall ? pad : Math.min(pad, 1)
      this.hits.push({ x: right - extra, y: this.y, cells: 1 + extra * 2, height: this.body, target: { kind: "close" } })
      const back = over ? color(palette.border ?? theme.border) : header
      if (over) {
        fill(buf, right - extra, y, 1 + extra * 2, 1, back)
        if (hint) text(buf, right - 6, y, "Esc", 3, dim, header)
      }
      text(buf, right, y, "×", 1, over ? fg : dim, back)
    }
    const listTop = this.y + this.body
    if (this.side) this.drawSidebar(buf, listTop, { header, base, fg, dim, accent, activeBg, activeFg })
    // Beside the sidebar the list starts one cell after it, else after the margin.
    const start = this.side ? this.x + this.side + 1 : this.x + margin
    const cells = this.side ? this.width - this.side - 1 - margin : this.width - 2 * margin
    const listPad = this.side ? 1 : pad
    if (!rows.length) text(buf, start + listPad, listTop, t("No results"), cells - 2 * listPad, dim, base)
    let y = listTop
    for (let i = this.first; i < lines.length; i++) {
      const line = lines[i]!
      const size = line.kind === "group" ? 1 : this.step
      if (y + size > listTop + this.room) break
      this.shown.push({ line, y })
      if (line.kind === "group") text(buf, start + listPad, y, groupTitle(line.group), cells - 2 * listPad, dim, base, true)
      else this.drawRow(buf, rows[line.index]!, line.index, y, { start, cells, pad: listPad, base, fg, dim, accent, activeBg, activeFg })
      y += size
    }
    const total = this.cells(lines, 0)
    if (total > this.room) {
      const track = this.room
      const thumb = Math.max(1, Math.round(track * track / total))
      const offset = Math.round((track - thumb) * this.cells(lines, 0, this.first) / (total - track))
      for (let i = 0; i < thumb; i++) text(buf, this.x + this.width - 1, listTop + offset + i, "▐", 1, dim, base)
    }
    if (this.step === 2 && this.width >= 48) this.drawCard(rows, total)
    else this.graphic.hide()
  }

  /** The sections, on the title's color. The section shown joins the list's
   * color; it takes the selection color while the sidebar has the keyboard. */
  private drawSidebar(buf: OptimizedBuffer, top: number, c: {
    header: RGBA; base: RGBA; fg: RGBA; dim: RGBA; accent: RGBA; activeBg: RGBA; activeFg: RGBA
  }): void {
    fill(buf, this.x, top, this.side, this.y + this.height - top, c.header)
    groupsOf(this.all()).forEach((group, i) => {
      const y = top + i * this.step
      if (y >= this.y + this.height) return
      const chosen = group === this.group && !this.query
      const strong = chosen && this.pane === "groups"
      const bg = strong ? c.activeBg : chosen ? c.base : c.header
      if (chosen) fill(buf, this.x + 1, y, this.side - 1, 1, bg)
      text(buf, this.x + 3, y, GROUP_ICONS[group].cell, 1, chosen ? c.accent : c.dim, bg)
      text(buf, this.x + 6, y, groupTitle(group), this.side - 8, strong ? c.activeFg : c.fg, bg, chosen)
      this.tabs.push({ group, y })
      this.hits.push({ x: this.x, y, cells: this.side, height: this.step, target: { kind: "group", group } })
    })
  }

  private drawRow(buf: OptimizedBuffer, row: Row, index: number, y: number, c: {
    start: number; cells: number; pad: number; base: RGBA; fg: RGBA; dim: RGBA; accent: RGBA; activeBg: RGBA; activeFg: RGBA
  }): void {
    const selected = index === this.selected && this.listFocused
    const bg = selected ? c.activeBg : c.base
    const ink = selected ? c.activeFg : c.fg
    this.hits.push({ x: c.start, y, cells: c.cells, height: this.step, target: { kind: "row", index } })
    if (selected) fill(buf, c.start, y, c.cells, 1, bg)
    let x = c.start + c.pad
    if (c.cells >= 21) {
      text(buf, x, y, row.icon, 2, selected ? c.accent : c.dim, bg)
      x += 4
    }
    let end = c.start + c.cells - c.pad
    if (c.cells >= 18) {
      // A switch shows its state on every row; an arrow marks the selected row that opens more.
      if (row.on !== undefined) text(buf, end - 1, y, row.on ? "●" : "○", 1, row.on ? c.accent : c.dim, bg)
      else if (selected) text(buf, end - 1, y, "›", 1, c.accent, bg)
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
      text(buf, end, y, value, available, selected ? c.activeFg : c.dim, bg)
      end -= 2
    }
    text(buf, x, y, row.label, end - x, ink, bg, selected)
  }

  private drawCard(rows: Row[], total: number): void {
    const p = currentTheme().workspace
    const bg = settingsPanel()
    const fg = p["header.foreground"] ?? theme.bright
    const muted = p["header.branch"] ?? theme.dim
    const accent = accentColor(this.appearance.accent)
    const selected = p["chat.userBackground"] ?? theme.treeSelected
    const selectedInk = p["chat.userForeground"] ?? fg
    const hover = p["sidebar.hoverBackground"] ?? theme.input
    const title = t("Settings")
    const placeholder = t("Search")
    const empty = rows.length ? "" : t("No results")
    const names = [...this.shown.map(({ line }) => line.kind === "group" ? groupTitle(line.group) : ""), ...this.tabs.map(tab => groupTitle(tab.group))]
    const before = total > this.room ? this.cells(this.lines(rows), 0, this.first) : 0
    const focus = this.listFocused ? "rows" : "groups"
    const key = JSON.stringify([currentTheme().type, title, placeholder, empty, this.query, rows, names, this.shown, this.tabs, this.side,
      this.group, focus, this.hoverGroup, before, total, this.room, this.selected, this.closeHovered,
      bg, fg, muted, accent, selected, selectedInk, hover, p.glass])
    this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      surfaceBox(ctx, 0, 0, w, h, 18, bg, p.glass)
      ctx.textAlign = "left"
      ctx.font = popupFont("title")
      ctx.fillStyle = fg
      const center = this.body * 9
      ctx.fillText(title, 26, center)
      const fieldLeft = Math.max(26 + Math.ceil(ctx.measureText(title).width) + 22, this.side ? this.side * 9 + 4 : 0)
      const fieldRight = w - 78
      if (fieldRight - fieldLeft >= 140) {
        surfaceBox(ctx, fieldLeft, center - 17, fieldRight - fieldLeft, 34, 17, hover, p.glass)
        magnifier(ctx, fieldLeft + 21, center, this.query ? fg : muted)
        ctx.font = popupFont("label")
        const room = fieldRight - fieldLeft - 58
        if (this.query) {
          ctx.fillStyle = fg
          const shown = fitGraphicText(ctx, this.query, room)
          ctx.fillText(shown, fieldLeft + 40, center)
          roundedBox(ctx, fieldLeft + 41 + ctx.measureText(shown).width, center - 9, 2, 18, 1, accent)
        } else {
          ctx.fillStyle = muted
          ctx.fillText(fitGraphicText(ctx, placeholder, room), fieldLeft + 40, center)
        }
      }
      surfaceBox(ctx, w - 58, center - 18, 36, 36, 18, hover, p.glass)
      settingsIcon(ctx, "close", w - 40, center, this.closeHovered ? accent : muted)

      // The sidebar: a tinted panel, the section shown as a raised tab.
      const side = this.side * 9
      if (side) {
        const top = this.body * 18
        ctx.save()
        ctx.globalAlpha = 0.55
        surfaceBox(ctx, 12, top - 8, side - 18, h - top - 4, 14, hover, p.glass)
        ctx.restore()
        for (const tab of this.tabs) {
          const mid = (tab.y - this.y + 1) * 18
          const chosen = tab.group === this.group && !this.query
          const strong = chosen && focus === "groups"
          if (chosen) surfaceBox(ctx, 20, mid - 16, side - 34, 32, 9, strong ? selected : bg, p.glass)
          else if (tab.group === this.hoverGroup) {
            ctx.save()
            ctx.globalAlpha = 0.6
            surfaceBox(ctx, 20, mid - 16, side - 34, 32, 9, selected, p.glass)
            ctx.restore()
          }
          settingsIcon(ctx, GROUP_ICONS[tab.group].icon, 43, mid, chosen ? accent : muted)
          ctx.textAlign = "left"
          ctx.font = popupFont("label", chosen)
          ctx.fillStyle = strong ? selectedInk : fg
          ctx.fillText(fitGraphicText(ctx, groupTitle(tab.group), side - 86), 66, mid)
        }
      }

      // The list: rows keep their right edge; beside the sidebar they start after it.
      const ox = side ? side - 8 : 0
      if (empty) {
        ctx.font = popupFont("label")
        ctx.fillStyle = muted
        ctx.fillText(empty, ox + 28, (this.body + 1) * 18)
      }
      for (const { line, y } of this.shown) {
        const top = (y - this.y) * 18
        if (line.kind === "group") {
          ctx.textAlign = "left"
          ctx.font = popupFont("detail", true)
          ctx.fillStyle = muted
          ctx.fillText(fitGraphicText(ctx, groupTitle(line.group), w - ox - 56), ox + 28, top + 11)
          continue
        }
        const row = rows[line.index]!
        const mid = top + 18
        const active = line.index === this.selected && focus === "rows"
        if (active) surfaceBox(ctx, ox + 18, mid - 17, w - ox - 36, 34, 10, selected, p.glass)
        const ink = active ? accent : muted
        settingsIcon(ctx, row.action, ox + 45, mid, ink)
        if (row.on !== undefined) drawSwitch(ctx, w - 26, mid, row.on, accent, muted, fg)
        else settingsIcon(ctx, "next", w - 38, mid, ink)
        ctx.textAlign = "left"
        ctx.font = popupFont("label", active)
        ctx.fillStyle = active ? selectedInk : fg
        ctx.fillText(fitGraphicText(ctx, row.label, w - ox - (row.value && row.on === undefined || row.swatch ? 280 : 150)), ox + 72, mid)
        if (row.swatch) drawThemeSwatch(ctx, row.swatch, w - 202, mid - 16, 138, 32)
        else if (row.value && row.on === undefined) {
          ctx.font = popupFont("detail")
          ctx.fillStyle = muted
          ctx.textAlign = "right"
          ctx.fillText(fitGraphicText(ctx, clean(row.value), 140), w - 64, mid)
        }
      }
      if (total > this.room) {
        const top = this.body * 18 + 6
        const track = this.room * 18 - 12
        const thumb = Math.max(18, track * this.room / total)
        roundedBox(ctx, w - 9, top + (track - thumb) * before / (total - this.room), 3, thumb, 1.5, muted)
      }
    }, p["chat.background"] ?? theme.bg)
  }
}

/** The end of `s` in `max` cells, so the newest typed text stays in view. */
function tail(s: string, max: number): string {
  if (width(s) <= max) return s
  const parts = chars(s)
  while (parts.length && width("…" + parts.join("")) > max) parts.shift()
  return "…" + parts.join("")
}

function magnifier(ctx: SKRSContext2D, x: number, y: number, ink: string): void {
  ctx.save()
  ctx.strokeStyle = ink
  ctx.lineWidth = 2
  ctx.lineCap = "round"
  ctx.beginPath()
  ctx.arc(x - 2, y - 2, 6.5, 0, Math.PI * 2)
  ctx.moveTo(x + 3, y + 3)
  ctx.lineTo(x + 8, y + 8)
  ctx.stroke()
  ctx.restore()
}

/** An on/off switch whose right edge is at `x`. */
function drawSwitch(ctx: SKRSContext2D, x: number, y: number, on: boolean, accent: string, muted: string, knob: string): void {
  const w = 42
  const h = 24
  ctx.save()
  if (!on) ctx.globalAlpha = 0.45
  roundedBox(ctx, x - w, y - h / 2, w, h, h / 2, on ? accent : muted)
  ctx.globalAlpha = 1
  ctx.fillStyle = on ? "#ffffff" : knob
  ctx.beginPath()
  ctx.arc(on ? x - h / 2 : x - w + h / 2, y, h / 2 - 3, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}
