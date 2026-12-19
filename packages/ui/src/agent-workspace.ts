// The conversation and task list share a model with the editor's chat pane.
import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { AgentsModel, clean, providerName } from "./agents-view"
import { accentColor, defaults } from "./chat-appearance"
import { fill, fit, outline, text, width } from "./draw"
import { t } from "./l10n"
import type { ModelUsage } from "./model-usage"
import type { Icons } from "./panels"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, type UsageIcon } from "./usage-icons"
import { RoundedEnds } from "./rounded-ends"
import { font, roundedBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"
import { WorkspaceIcon } from "./workspace-icon"
import { navActions, type NavAction } from "./workspace-layout"

export class Chat extends AgentsModel {
  accountId?: string
  accountLabel?: string

  constructor(readonly id: number, public providerId: string) {
    super()
  }

  title(): string {
    const first = this.entries[0]
    const prompt = first?.kind === "user" ? first.text : this.input.text
    return fit(clean(prompt.slice(0, 256)).replace(/\s+/g, " ").trim(), 80) || t("New Chat")
  }
}

export class Conversations {
  private nextId = 1
  private custom: string[] = []
  private preferred = "claude"
  active = new Chat(this.nextId++, this.preferred)
  readonly chats = [this.active]

  get running(): Chat | undefined {
    return this.chats.find((c) => c.running)
  }

  configure(provider: string, custom: string[]): void {
    this.custom = custom
    if (this.preferred !== provider && !this.active.accountId && !this.active.entries.length && !this.active.input.text) {
      this.active.providerId = provider
    }
    this.preferred = provider
    for (const chat of this.chats) chat.provider = this.name(chat.providerId, chat.accountLabel)
  }

  providers(): string[] {
    return this.custom.length ? ["claude", "codex", "custom"] : ["claude", "codex"]
  }

  name(id: string, accountLabel?: string): string {
    const name = providerName(id, this.custom)
    return accountLabel ? name + " · " + accountLabel : name
  }

  start(provider = this.active.providerId, account?: { id: string; label: string }, force = false): void {
    if (force || this.active.entries.length || this.active.input.text) {
      // Keep at most 32 conversations in memory. Never drop an unfinished draft.
      const oldest = this.chats.at(-1)
      if (this.chats.length >= 32) {
        if (oldest?.running || oldest?.input.text) throw new Error(t("Finish the oldest chat before starting another."))
        this.chats.pop()
      }
      this.active = new Chat(this.nextId++, provider)
      this.chats.unshift(this.active)
    }
    this.active.providerId = provider
    this.active.accountId = account?.id
    this.active.accountLabel = account?.label
    this.active.provider = this.name(provider, account?.label)
  }

  close(chat: Chat): boolean {
    const index = this.chats.indexOf(chat)
    if (index < 0 || chat.running) return false
    if (this.chats.length === 1) {
      const blank = new Chat(this.nextId++, chat.providerId)
      blank.accountId = chat.accountId
      blank.accountLabel = chat.accountLabel
      blank.provider = this.name(chat.providerId, chat.accountLabel)
      this.chats[0] = this.active = blank
    } else {
      this.chats.splice(index, 1)
      if (this.active === chat) this.active = this.chats[Math.min(index, this.chats.length - 1)]!
    }
    return true
  }

  cycle(step: number): void {
    if (!Number.isInteger(step)) return
    const n = this.chats.length
    const index = this.chats.indexOf(this.active)
    this.active = this.chats[(index + step % n + n) % n]!
  }
}

export type WorkspaceAction =
  | "details" | { projectPath: string } | "projects" | "accounts" | "themePresets" | "agentIcon" | "themeJson" | "computerUse" | "refreshUsage"
  | "terminal" | "addTab" | "split" | "splitMenu" | "closeChat" | "nextChat" | "previousChat" | "tabs" | "unsplit" | "focusLeft" | "focusRight"
  | "settings" | "customize" | "theme" | "menu" | "commands" | "chat" | "git" | "new" | "chats" | "provider" | "files"
  | "editor" | "send" | "stop" | "tools" | Chat | { usageProvider: string }
type Hit = { x: number; y: number; cells: number; action: WorkspaceAction }

export class WorkspaceSurface extends Renderable {
  appearance = defaults
  protected get accent(): string { return accentColor(this.appearance.accent) }
  // Terminal images can cover a picker even when it has a higher z-index.
  pickerBottom = 0
  protected hits: Hit[] = []
  private hover: { x: number; y: number } | null = null

  constructor(ctx: RenderContext, options: { flexGrow?: number; flexShrink?: number; height?: number; width?: number }, action: (a: WorkspaceAction) => void) {
    super(ctx, { ...options, visible: false })
    const hit = (x: number, y: number) => this.hits.find((h) => h.y === y && x >= h.x && x < h.x + h.cells)
    this.onMouseDown = (e) => {
      const target = hit(e.x, e.y)
      if (target && e.button === 0) action(target.action)
    }
    this.onMouseMove = (e) => {
      if (this.hover?.x === e.x && this.hover.y === e.y) return
      this.hover = { x: e.x, y: e.y }
      this.requestRender()
    }
    this.onMouseOut = () => {
      this.hover = null
      this.requestRender()
    }
  }

  protected button(x: number, y: number, cells: number, action: WorkspaceAction, rows = 1): boolean {
    for (let i = 0; i < rows; i++) this.hits.push({ x, y: y + i, cells, action })
    return this.hovered(x, y, cells, rows)
  }

  protected hovered(x: number, y: number, cells: number, rows: number): boolean {
    const p = this.hover
    return !!p && p.x >= x && p.x < x + cells && p.y >= y && p.y < y + rows
  }
}

export class WorkspaceNav extends WorkspaceSurface {
  private readonly buttons = new Map<NavAction, WorkspaceIcon>()
  private readonly gear: WorkspaceGraphic
  page: "chat" | "git" | "review" = "chat"
  count = 0
  hint = ""
  columns = defaults.iconSize * 2 + 4
  private iconSize = defaults.iconSize

  constructor(ctx: RenderContext, readonly icons: Icons, action: (a: WorkspaceAction) => void) {
    super(ctx, { flexShrink: 0 }, action)
    this.width = this.columns
    for (const name of navActions) this.buttons.set(name, new WorkspaceIcon(ctx, this, name, icons.images))
    this.gear = new WorkspaceGraphic(ctx, this, icons.images)
  }

  layoutFor(width: number, height: number): void {
    const size = this.size(width, height)
    const auto = size === 1 ? 5 : size * 2 + (width < 64 ? 2 : 4)
    // A narrow window keeps its sidebar and room for the composer.
    this.columns = Math.min(this.appearance.sidebarWidth ?? auto, Math.max(5, width - 24))
    this.iconSize = Math.min(size, Math.floor(this.columns / 2))
    this.width = this.columns
    for (const [action, icon] of this.buttons) {
      icon.resize(Math.max(2, this.iconSize))
      icon.style(this.appearance.iconStyles?.[action] ?? this.appearance.iconStyle)
    }
  }

  private size(width: number, height: number): number {
    if (width < 40 || height < 15) return 1
    return Math.min(this.appearance.iconSize, Math.floor((height - 1) / navActions.length))
  }

  protected override destroySelf(): void {
    this.gear.dispose()
    for (const icon of this.buttons.values()) icon.dispose()
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    this.hint = ""
    this._ctx.setCursorPosition(0, 0, false)
    const palette = currentTheme().workspace
    const background = palette["sidebar.background"] ?? theme.panel
    fill(buf, this.x, this.y, this.width, this.height, color(background))
    const names = { new: t("New Chat"), chats: t("Chats"), chat: t("Chat"), git: "Git", menu: t("Menu") + (this.page === "chat" ? " · Tab" : "") }
    const glyphs = { new: "+", chats: "◷", chat: this.icons.glyph.agents, git: this.icons.glyph.scm, menu: "•••" }
    const size = this.iconSize
    const step = Math.min(size + this.appearance.iconGap, Math.max(1, Math.floor(this.height / navActions.length)))
    const free = Math.max(0, this.height - step * navActions.length)
    const settingsHeight = Math.min(3, free)
    const extra = free - settingsHeight
    const offset = this.appearance.toolbar === "bottom" ? extra : this.appearance.toolbar === "center" ? Math.floor(extra / 2) : Math.min(1, extra)
    let y = this.y + offset
    // Keep the user's last action pinned. Short windows still offer Settings via Tab.
    if (settingsHeight) {
      const row = this.y + this.height - step - settingsHeight
      const over = this.button(this.x, row, this.width, "settings", settingsHeight)
      const surface = over ? palette["sidebar.hoverBackground"] ?? theme.treeSelected : background
      const ink = over ? this.accent : palette["sidebar.icon"] ?? theme.fg
      if (over) {
        this.hint = t("Settings") + " · Ctrl+,"
        fill(buf, this.x, row, this.width, settingsHeight, color(surface))
      }
      const x = this.x + Math.floor(this.width / 2)
      const graphic = size > 1 && settingsHeight >= 2 && row >= this.pickerBottom
        ? this.gear.draw(x - 2, row, 4, 2, ink + surface, (ctx, w, h) => {
            ctx.fillStyle = surface
            ctx.fillRect(0, 0, w, h)
            settingsIcon(ctx, "editorSettings", w / 2, h / 2, ink)
          })
        : this.gear.hide()
      if (!graphic) text(buf, this.x + Math.floor((this.width - 1) / 2), row + Math.floor(settingsHeight / 2), "⚙", 1, color(ink), color(surface))
    } else this.gear.hide()
    const order = this.appearance.iconOrder
    for (const action of order) {
      const icon = this.buttons.get(action)!
      if (action === order.at(-1)) y = this.y + this.height - step
      if (y < this.y || y + step > this.y + this.height) {
        icon.hide()
        continue
      }
      const hovered = this.button(this.x, y, this.width, action, step)
      if (hovered) this.hint = names[action]
      const active = this.page === action || (this.page === "review" && action === "git")
      const ink = active ? palette["sidebar.activeIcon"] ?? this.accent
        : hovered ? palette["sidebar.hoverIcon"] ?? theme.bright : palette["sidebar.icon"] ?? theme.fg
      const surface = hovered ? palette["sidebar.hoverBackground"] ?? theme.treeSelected
        : active ? palette["chat.userBackground"] ?? theme.treeSelected : background
      const center = this.x + Math.floor(this.width / 2)
      const top = y + Math.floor((step - size) / 2)
      if (active || hovered) {
        const inset = this.width >= size * 2 + 4 ? 1 : 0
        fill(buf, this.x + inset, top, this.width - inset * 2, size, color(surface))
        if (active && inset) {
          for (let i = 0; i < size; i++) text(buf, this.x, top + i, "▎", 1, color(ink), color(background))
        }
      }
      if (size > 1) {
        icon.draw(buf, center - size, top, ink, surface, top < this.pickerBottom)
        if (action === "git" && this.appearance.showBadge && this.count && this.width >= size * 2 + 4) {
          text(buf, center + size, top, String(Math.min(99, this.count)), 2, color(palette["sidebar.badge"] ?? this.accent), color(surface), true)
        }
      } else {
        icon.hide()
        const glyph = glyphs[action]
        text(buf, center - Math.floor(width(glyph) / 2), top, glyph, this.width, color(ink), color(surface), active || hovered)
      }
      y += step
    }
  }
}

export class ProjectHeader extends WorkspaceSurface {
  project = ""
  projectIcon = ""
  projectsEnabled = true
  detailsOpen = false
  running = false

  constructor(ctx: RenderContext, private nav: WorkspaceNav, action: (a: WorkspaceAction) => void) {
    super(ctx, { height: 3, flexShrink: 0 }, action)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const bg = color(palette["header.background"] ?? theme.bg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const y = this.y + Math.floor(this.height / 2)
    const end = this.x + this.width - 2
    const toggle = this.button(this.x + 1, this.y, 3, "details", this.height)
    const toggleInk = toggle || this.detailsOpen ? this.accent : palette["header.branch"] ?? theme.dim
    text(buf, this.x + 2, y, this.detailsOpen ? "◧" : "▤", 1, color(toggleInk), bg)
    let at = this.x + 5
    const room = end - at - (this.running ? 3 : 0)
    const icon = this.projectIcon && fit(clean(this.projectIcon).replace(/\n/g, "").trim(), 4)
    const name = icon ? icon + " " + this.project : this.project
    const marker = room >= 6 && name ? " ▾" : ""
    const label = this.appearance.showProject ? fit(name, Math.min(32, room - width(marker))) + marker : ""
    const hover = !!label && this.button(at, this.y, width(label), this.projectsEnabled ? "projects" : "files", this.height)
    const hint = toggle ? (this.detailsOpen ? t("Hide Sidebar") : t("Show Sidebar"))
      : hover ? (this.projectsEnabled ? t("Projects") : t("Files")) : this.nav.hint
    if (hint && width(label) + width(hint) + 3 > room) {
      text(buf, at, y, hint, end - at, color(this.accent), bg)
      return
    }
    at += text(buf, at, y, label, end - at, color(hover ? this.accent : palette["header.foreground"] ?? theme.bright), bg, true)
    if (this.running) at += text(buf, at, y, "  ●", end - at, color(palette["header.running"] ?? theme.ok), bg)
    if (hint) {
      if (label || this.running) at += 3
      text(buf, at, y, hint, end - at, color(theme.dim), bg)
    }
  }
}

function usageLabel({ name, percent }: ModelUsage, kind?: UsageIcon) {
  const title = fit(clean(name).replace(/\s+/g, " ").trim(), 32)
  const symbol = kind ? "" : fit(title, 10)
  const value = percent !== null && Number.isFinite(percent) && percent >= 0 && percent <= 100 ? Math.round(percent) + "%" : "—"
  return { title, symbol, kind, value, action: { usageProvider: name }, cells: (kind ? 2 : width(symbol)) + width(value) + 3 }
}

/** The branch yields space to complete provider indicators and the refresh action. */
export class UsageBar extends WorkspaceSurface {
  branch = ""
  refreshing = false
  usageEnabled = true
  private readonly badges = new Map<UsageIcon, WorkspaceIcon>()
  private providers: readonly ModelUsage[] = []
  private labels: ReturnType<typeof usageLabel>[] = []

  get usage(): readonly ModelUsage[] {
    return this.providers
  }

  set usage(items: readonly ModelUsage[]) {
    if (this.providers === items) return
    this.providers = items
    const used = new Set<UsageIcon>()
    this.labels = items.map(item => {
      const kind = usageIcon(item.name)
      if (!kind || used.has(kind)) return usageLabel(item)
      used.add(kind)
      if (!this.badges.has(kind)) this.badges.set(kind, new WorkspaceIcon(this._ctx, this, kind, this.nav.icons.images))
      return usageLabel(item, kind)
    })
    for (const badge of this.badges.values()) badge.hide()
    this.requestRender()
  }

  constructor(ctx: RenderContext, private nav: WorkspaceNav, action: (a: WorkspaceAction) => void) {
    super(ctx, { height: 1, flexShrink: 0 }, action)
  }

  protected override destroySelf(): void {
    for (const badge of this.badges.values()) badge.dispose()
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const background = palette["header.background"] ?? theme.bg
    const bg = color(background)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const y = this.y + Math.floor(this.height / 2)
    const right = this.x + this.width
    const end = right - (this.width >= 10 ? 2 : 0)
    const dim = palette["header.branch"] ?? theme.dim
    let left = end
    let hint = ""
    const visible = new Set<UsageIcon>()
    if (this.usageEnabled && y >= this.pickerBottom && this.width > 0) {
      const fg = palette["header.usage"] ?? palette["header.foreground"] ?? theme.bright
      const refreshCells = this.width >= 3 ? 3 : 1
      const refresh = end - refreshCells
      const hover = this.button(refresh, this.y, refreshCells, "refreshUsage", this.height)
      if (hover) hint = t("Refresh")
      const refreshInk = color(hover ? this.accent : palette["header.refresh"] ?? dim)
      text(buf, refresh + Math.floor(refreshCells / 2), y, this.refreshing ? "…" : "↻", 1, refreshInk, bg, true)

      const label = t("Usage")
      const labelCells = width(label) + 2
      const room = refresh - this.x
      const first = this.labels[0]?.cells ?? 0
      const showLabel = room >= labelCells && (first > room || first + labelCells <= room)
      let required = showLabel ? labelCells : 0
      for (const item of this.labels) {
        if (required + item.cells > room) break
        required += item.cells
      }
      left = refresh - required
      let x = left
      if (showLabel) {
        const over = this.button(x, this.y, labelCells - 1, "accounts", this.height)
        x += text(buf, x, y, label, labelCells, color(over ? this.accent : dim), bg) + 2
      }
      for (const { title, kind, symbol, value, action, cells } of this.labels) {
        if (x + cells > refresh) break
        const over = this.button(x, this.y, cells - 1, action, this.height)
        if (over) hint = title
        if (kind) {
          const tint = kind === "claude" ? accentColor("coral") : kind === "antigravity" ? accentColor("blue") : fg
          const ink = over ? this.accent : palette["header.usage"] ?? tint
          this.badges.get(kind)!.draw(buf, x, y, ink, background)
          visible.add(kind)
          x += 3
        } else x += text(buf, x, y, symbol, refresh - x, color(over ? this.accent : fg), bg, true) + 1
        x += text(buf, x, y, value, refresh - x, color(over ? this.accent : fg), bg, true) + 2
      }
    }
    for (const [kind, badge] of this.badges) if (!visible.has(kind)) badge.hide()

    if (hint && left - this.x >= width(hint) + 2) {
      left -= width(hint) + 2
      text(buf, left, y, hint, width(hint), color(dim), bg)
    }
    const start = this.x + 3
    const room = Math.min(32, left - start - 2)
    if (this.branch && this.appearance.showBranch && room >= 6) {
      const label = fit(this.nav.icons.glyph.scm + " " + this.branch, room)
      const hover = this.button(start, this.y, width(label), "git", this.height)
      text(buf, start, y, label, room, color(hover ? this.accent : dim), bg)
    }
  }
}

export class ChatWorkspace extends WorkspaceSurface {
  view?: Chat
  hasFocus = false
  context = ""

  popup?: { left: number; top: number; width: number; height: number }

  private unobstructed(x: number, y: number, w: number, h: number): boolean {
    if (y < this.pickerBottom) return false
    const p = this.popup
    return !p || x + w <= p.left || y + h <= p.top || x >= p.left + p.width || y >= p.top + p.height
  }

  private readonly edges: RoundedEnds
  private readonly headline: WorkspaceGraphic
  private readonly actions: WorkspaceGraphic
  private readonly mark: WorkspaceIcon
  private readonly providerIcons = new Map<UsageIcon, WorkspaceIcon>()
  private readonly send: WorkspaceIcon
  private readonly stop: WorkspaceIcon

  constructor(ctx: RenderContext, readonly sessions: Conversations, private readonly icons: Icons, action: (a: WorkspaceAction) => void) {
    super(ctx, { flexGrow: 1 }, action)
    this.edges = new RoundedEnds(ctx, this, icons.images)
    this.headline = new WorkspaceGraphic(ctx, this, icons.images)
    this.actions = new WorkspaceGraphic(ctx, this, icons.images)
    this.mark = new WorkspaceIcon(ctx, this, "mark", icons.images)
    this.send = new WorkspaceIcon(ctx, this, "send", icons.images)
    this.stop = new WorkspaceIcon(ctx, this, "stop", icons.images)
    this.onMouseScroll = (e) => {
      if (e.scroll?.direction !== "up" && e.scroll?.direction !== "down") return
      const chat = this.view ?? this.sessions.active
      chat.scroll(e.scroll.direction === "up" ? -3 : 3)
      this.requestRender()
    }
  }

  protected override destroySelf(): void {
    for (const icon of this.providerIcons.values()) icon.dispose()
    this.edges.dispose()
    this.headline.dispose()
    this.actions.dispose()
    this.mark.dispose()
    this.send.dispose()
    this.stop.dispose()
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    if (this.width < 4 || this.height < 1) {
      this.edges.finish()
      this.headline.hide()
      this.actions.hide()
      for (const icon of this.providerIcons.values()) icon.hide()
      this.mark.hide()
      this.send.hide()
      this.stop.hide()
      return
    }
    const a = this.appearance
    const palette = currentTheme().workspace
    const background = palette["chat.background"] ?? theme.bg
    const bg = color(background)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const margin = Math.min(a.chatPadding, this.width < 36 ? 1 : Math.floor((this.width - 18) / 2))
    const w = Math.min(a.chatWidth, this.width - 2 * margin)
    const offset = a.chatAlign === "left" ? margin : a.chatAlign === "right" ? this.width - w - margin : Math.floor((this.width - w) / 2)
    const x = this.x + offset
    const chat = this.view ?? this.sessions.active
    const footer = this.height >= 10 ? 5 + Math.min(a.composerMargin, this.height - 8) : this.height >= 4 ? 2 : 1
    const rows = this.height - footer
    let top = this.y + rows
    const welcome = !chat.entries.length && a.showMascot && rows >= 10 && w >= 18
    if (!chat.entries.length && rows >= 6 && a.welcomePosition === "center") top = this.y + Math.floor(rows / 2) + (welcome ? 2 : 0)
    const title = t("What would you like to work on?")
    const titleInk = palette["chat.foreground"] ?? theme.bright
    const hero = welcome && a.showPlaceholder && w >= 42 && top >= this.y + 11 && this.unobstructed(x, top - 10, w, 10)
      ? this.headline.draw(x, top - 4, w, 3, [title, background, titleInk].join("|"), (ctx, width, height) => {
          ctx.fillStyle = background
          ctx.fillRect(0, 0, width, height)
          ctx.textAlign = "center"
          ctx.font = font(26, 700)
          ctx.fillStyle = titleInk
          ctx.fillText(title, width / 2, height / 2, width - 24)
        })
      : this.headline.hide()
    const markY = top - (hero ? 10 : 7)
    if (welcome && this.unobstructed(x + Math.floor(w / 2) - 6, markY, 12, 5)) {
      const style = a.iconStyles?.mark ?? a.iconStyle
      this.mark.style(style === "puppy" || style === "cat" || style === "folded" ? style : "line")
      this.mark.draw(buf, x + Math.floor(w / 2) - 6, markY, palette["chat.mark"] ?? this.accent, background)
    } else this.mark.hide()
    if (chat.entries.length) {
      const padding = rows > 10 ? 2 : 0
      const pad = Math.min(a.messagePadding, Math.floor((w - 1) / 2))
      const room = w - 2 * pad
      const ink = {
        user: palette["chat.userForeground"] ?? theme.bright,
        agent: palette["chat.foreground"] ?? theme.fg,
        working: palette["chat.agent"] ?? this.accent,
        tool: palette["chat.tool"] ?? theme.dim,
        context: palette["chat.context"] ?? theme.dim,
        note: palette["chat.note"] ?? theme.dim,
        error: palette["chat.error"] ?? theme.error,
        hint: theme.dim,
      }
      const lines = chat.visible(room, rows - padding, Date.now(), rows > 10, a)
      // One bubble per prompt, including wrapped lines and intentional blank lines.
      let bubbleEnd = 0
      let bubbleWidth = 0
      lines.forEach((line, i) => {
        const y = this.y + Math.floor(padding / 2) + i
        const user = line.style === "user"
        const bubble = user && a.userBubble
        const back = bubble ? color(palette["chat.userBackground"] ?? theme.treeSelected) : bg
        const length = Math.min(room, width(line.text))
        if (bubble && i >= bubbleEnd) {
          bubbleWidth = length
          bubbleEnd = i + 1
          while (lines[bubbleEnd]?.style === "user") {
            bubbleWidth = Math.max(bubbleWidth, Math.min(room, width(lines[bubbleEnd]!.text)))
            bubbleEnd++
          }
        }
        const indent = user && a.userAlign === "right" ? room - (bubble ? bubbleWidth : length) : 0
        if (bubble) {
          const cols = bubbleWidth + pad * 2
          fill(buf, x + indent, y, cols, 1, back)
          if (padding && cols > 2) {
            if (lines[i - 1]?.style !== "user" && !lines[i - 1]?.text) {
              const height = bubbleEnd - i + 2
              if (pad >= 2 && !lines[bubbleEnd]?.text && this.unobstructed(x + indent, y - 1, cols, height)) {
                this.edges.draw(x + indent, y - 1, cols, height, palette["chat.userBackground"] ?? theme.treeSelected, background, true)
              }
              text(buf, x + indent, y - 1, "▄".repeat(cols), cols, back, bg)
            }
            if (i + 1 === bubbleEnd && !lines[bubbleEnd]?.text) {
              text(buf, x + indent, y + 1, "▀".repeat(cols), cols, back, bg)
            }
          }
        }
        const at = x + indent + pad
        const hovered = line.style === "tool" && this.button(at, y, length, "tools")
        if (line.style === "working" && line.text === chat.provider && room >= 12) {
          const provider = usageIcon(chat.provider)
          const prefix = provider ? usageGlyphs[provider][0]!.trim() : "●"
          text(buf, at, y, prefix, 1, color(ink.working), bg)
          text(buf, at + 2, y, line.text, room - 2, color(ink.working), bg, true)
        } else text(buf, at, y, line.text, room, color(hovered ? this.accent : ink[line.style]), back, line.style === "working")
      })
    }
    this.composer(buf, x, top, w, footer, hero)
    if (!chat.entries.length && !chat.input.text && a.showQuickActions && top + 7 < this.y + this.height) {
      this.shortcuts(buf, x, top + 6, w)
    } else this.actions.hide()
    this.edges.finish()
    if (!this.hasFocus) this.button(this.x, this.y, this.width, "chat", this.height)
  }

  private shortcuts(buf: OptimizedBuffer, x: number, y: number, w: number): void {
    const palette = currentTheme().workspace
    const items = [
      { name: t("Chats"), icon: "◷", action: "chats" },
      { name: "Git", icon: this.icons.glyph.scm, action: "git" },
      { name: t("Menu"), icon: "•••", action: "menu" },
    ] as const
    const lengths = items.map(item => width(item.icon) + width(item.name) + 5)
    const total = lengths.reduce((a, b) => a + b) + 4
    if (total > w) {
      this.actions.hide()
      return
    }
    let at = x + Math.floor((w - total) / 2)
    const start = at
    const surface = palette["header.background"] ?? theme.panel
    const hovered = palette["sidebar.hoverBackground"] ?? theme.treeSelected
    const background = palette["chat.background"] ?? theme.bg
    const ink = palette["header.foreground"] ?? theme.fg
    let hover = -1
    let next = start
    for (const [i, cells] of lengths.entries()) {
      if (this.hovered(next, y, cells, 2)) hover = i
      next += cells + 2
    }
    const graphic = this.unobstructed(at, y, total, 2)
      ? this.actions.draw(at, y, total, 2, [items[0].name, items[2].name, surface, background, hovered, ink, this.accent, hover].join("|"), (ctx, width, height) => {
          ctx.fillStyle = background
          ctx.fillRect(0, 0, width, height)
          let x = 0
          ctx.textAlign = "center"
          ctx.font = font(14, 550)
          items.forEach((item, i) => {
            const button = lengths[i]! * 9
            roundedBox(ctx, x, 1, button, height - 2, 16, i === hover ? hovered : surface)
            ctx.fillStyle = i === hover ? this.accent : ink
            const icon = i === 1 ? "⑂" : item.icon
            ctx.fillText(icon + "  " + item.name, x + button / 2, height / 2, button - 18)
            x += button + 18
          })
        })
      : this.actions.hide()
    items.forEach((item, i) => {
      const cells = lengths[i]!
      const over = this.button(at, y, cells, item.action, graphic ? 2 : 1)
      const inkBg = over ? palette["sidebar.hoverBackground"] ?? theme.treeSelected : palette["header.background"] ?? theme.panel
      const surface = color(inkBg)
      const ink = color(over ? this.accent : palette["header.branch"] ?? theme.dim)
      fill(buf, at, y, cells, 1, surface)
      text(buf, at + 2, y, item.icon + " " + item.name, cells - 4, ink, surface)
      at += cells + 2
    })
  }

  private composer(buf: OptimizedBuffer, x: number, top: number, w: number, rows: number, hero: boolean): void {
    const chat = this.view ?? this.sessions.active
    const a = this.appearance
    const palette = currentTheme().workspace
    const panel = rows >= 5 && w >= 18
    const y = top + (panel ? 1 : 0)
    const n = a.showSendButton ? (panel ? 9 : Math.min(5, w)) : 0
    const pad = panel ? Math.min(a.composerPadding, Math.floor((w - n - 1) / 2)) : 0
    const inside = w - pad - (panel ? Math.max(pad, n) : 0)
    const surface = palette["composer.background"] ?? (currentTheme().type === "dark" ? theme.input : theme.panel)
    const bg = color(surface)
    fill(buf, x, top, w, panel ? 5 : rows, bg)
    const rounded = panel && pad >= 2 && this.unobstructed(x, top, w, 5) && this.edges.draw(x, top, w, 5, surface, palette["chat.background"] ?? theme.bg)
    if (!rounded && panel && pad > 0 && this.hasFocus) outline(buf, x, top, w, 5, color(palette.border ?? theme.border), bg)
    const view = chat.input.view(inside)
    const askAgent = a.showProvider && (!panel || hero)
    const placeholder = !a.showPlaceholder ? "" : askAgent ? t("Ask {0}", chat.provider) : t("What would you like to work on?")
    const inputInk = view.text ? palette["composer.foreground"] ?? theme.bright : palette["composer.placeholder"] ?? theme.dim
    text(buf, x + pad, y, view.text || placeholder, inside, color(inputInk), bg)
    if (this.hasFocus) this._ctx.setCursorPosition(x + pad + view.cursor + 1, y + 1, true)
    const largeSend = a.showSendButton && panel && this.unobstructed(x + w - n + 1, top + 1, 6, 3)
    if (!largeSend || chat.running) this.send.hide()
    if (!largeSend || !chat.running) this.stop.hide()
    const kind = a.showProvider && panel && inside >= 18 && this.unobstructed(x + pad, top + 3, 2, 1) ? usageIcon(chat.provider) : undefined
    for (const [key, icon] of this.providerIcons) if (key !== kind) icon.hide()
    if (rows < 2) {
      this.button(x, top, w, "chat")
      return
    }
    const base = top + (panel ? 3 : 1)
    const sendX = x + w - (panel ? Math.max(pad, n) : n)
    const overSend = a.showSendButton && this.button(sendX, panel ? top : base, n, chat.running ? "stop" : "send", panel ? 5 : 1)
    const ink = chat.running ? palette["composer.stop"] ?? theme.error : overSend ? theme.bright : palette["composer.send"] ?? this.accent
    const icon = chat.running ? this.stop : this.send
    if (largeSend) icon.draw(buf, sendX + 1, top + 1, ink, surface)
    else if (a.showSendButton) text(buf, sendX, base, chat.running ? "  ■  " : "  ↑  ", n, color(ink), bg, true)
    const lead = kind ? 3 : 0
    const providerRoom = sendX - x - pad - lead
    const label = a.showProvider ? fit(chat.provider + "  ▾", providerRoom) : ""
    const over = !!label && this.button(x + pad, base - (panel ? 1 : 0), width(label) + lead, "provider", panel ? 2 : 1)
    this.button(x, top, w, "chat", panel ? 5 : rows)
    const providerInk = over ? this.accent : palette["composer.provider"] ?? theme.fg
    if (kind) {
      let badge = this.providerIcons.get(kind)
      if (!badge) {
        badge = new WorkspaceIcon(this._ctx, this, kind, this.icons.images)
        this.providerIcons.set(kind, badge)
      }
      badge.draw(buf, x + pad, base, providerInk, surface)
    }
    const provider = lead + text(buf, x + pad + lead, base, label, providerRoom, color(providerInk), bg)
    if (this.context && a.showContext) {
      const at = x + pad + (provider ? provider + 2 : 0)
      text(buf, at, base, "@ " + this.context, sendX - at - 1, color(palette["composer.context"] ?? theme.dim), bg)
    }
    if (panel && overSend) {
      const help = chat.running ? t("Stop") : t("Send")
      text(buf, x + w - pad - Math.min(inside, width(help)), base + 1, help, inside, color(ink), bg)
    } else if (panel && over) text(buf, x + pad, base + 1, t("Agents"), inside, color(theme.dim), bg)
  }
}
