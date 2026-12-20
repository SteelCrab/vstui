import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import { WorkspaceSurface, Chat, tabTitle, type WorkspaceAction } from "./agent-workspace"
import { drawContextRing } from "./context-gauge"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo, type UsageIcon } from "./usage-icons"
import { fitGraphicText, font, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"
import { workspaceSymbol } from "./workspace-symbols"

type Tool = "new" | "tabs"
type Control = { glyph: string; hint: string; action: Tool }
type Button = { action: Tool; ink: string; paint: string }
type Tab = { chat: Chat; title: string; summary: string; marker: string; cells: number; running: boolean; group: boolean }
type TabImage = Omit<Tab, "chat" | "running"> & {
  provider?: UsageIcon; providerInk: string; markerInk: string
  ink: string; paint: string; focused: boolean; close: number; closeInk: string
}
const MIN_TAB = 12

function icon(ctx: SKRSContext2D, action: Tool | "split" | "closeChat", x: number, y: number, ink: string): void {
  if (action === "tabs") return workspaceSymbol(ctx, "menu", x, y, ink)
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = ink
  ctx.lineWidth = 3
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.beginPath()
  switch (action) {
    case "new":
      ctx.moveTo(-10, 0)
      ctx.lineTo(10, 0)
      ctx.moveTo(0, -10)
      ctx.lineTo(0, 10)
      break
    case "split":
      ctx.lineWidth = 2.5
      ctx.roundRect(-11, -9, 22, 18, 3)
      ctx.moveTo(0, -9)
      ctx.lineTo(0, 9)
      break
    case "closeChat":
      ctx.lineWidth = 2.5
      ctx.moveTo(-6, -6)
      ctx.lineTo(6, 6)
      ctx.moveTo(6, -6)
      ctx.lineTo(-6, 6)
      break
  }
  ctx.stroke()
  ctx.restore()
}

function drawButton(ctx: SKRSContext2D, x: number, y: number, size: number, button: Button, glass?: string): void {
  surfaceBox(ctx, x, y - 20, size, 40, 12, button.paint, glass)
  ctx.save()
  ctx.translate(x + size / 2, y)
  if (size < 36) ctx.scale(0.72, 0.72)
  icon(ctx, button.action, 0, 0, button.ink)
  ctx.restore()
}

function drawTitle(ctx: SKRSContext2D, x: number, y: number, tab: TabImage, glass?: string): void {
  const w = tab.cells * 9
  const body = w - tab.close * 9
  const compact = tab.cells - tab.close < 10
  const size = compact ? 15 : 18
  surfaceBox(ctx, x, y - 20, w, 40, 12, tab.paint, glass)
  ctx.font = font(17, tab.focused ? 650 : 500)
  let left = x + (compact ? 8 : 12)
  if (tab.marker) {
    ctx.save()
    ctx.translate(left + size / 2, y)
    ctx.scale(size / 18, size / 18)
    if (tab.marker === "●") drawContextRing(ctx, 0, 0, 7.5, tab.markerInk, 0.25)
    else if (tab.marker === "?") {
      ctx.fillStyle = tab.markerInk
      ctx.textAlign = "center"
      ctx.fillText("?", 0, 0)
    } else {
      ctx.scale(0.72, 0.72)
      icon(ctx, "split", 0, 0, tab.markerInk)
    }
    ctx.restore()
    left += size + 5
  }
  if (tab.group) {
    ctx.save()
    ctx.translate(left + size / 2, y)
    ctx.scale(size / 26, size / 26)
    icon(ctx, "split", 0, 0, tab.providerInk)
    ctx.restore()
  } else if (tab.provider) usageLogo(ctx, tab.provider, left + size / 2, y, tab.providerInk, size)
  else {
    ctx.save()
    ctx.translate(left + size / 2, y)
    ctx.scale(size / 34, size / 34)
    settingsIcon(ctx, "provider", 0, 0, tab.providerInk)
    ctx.restore()
  }
  left += size + (compact ? 4 : 6)
  const room = x + body - left - (tab.close ? 0 : 10)
  const badge = width(tab.summary) * 9
  ctx.fillStyle = tab.ink
  if (room > badge) ctx.fillText(fitGraphicText(ctx, tab.title, (room - badge) * 1.12), left, y, room - badge)
  if (badge) {
    ctx.font = font(14, 550)
    ctx.fillText(tab.summary, x + body - badge, y, badge)
  }
  if (tab.close) icon(ctx, "closeChat", x + body + tab.close * 4.5, y, tab.closeInk)
}

/** Give the active title first choice, then share leftover space among
 * longer titles once the short ones have their natural width. */
function fitTabs(tabs: Tab[], active: Chat, room: number): void {
  const current = tabs.find(tab => tab.chat === active)
  if (current) {
    current.cells = Math.min(current.cells, room - MIN_TAB * (tabs.length - 1))
    room -= current.cells
  }
  const others = tabs.filter(tab => tab !== current).sort((a, b) => a.cells - b.cells)
  others.forEach((tab, i) => {
    tab.cells = Math.min(tab.cells, Math.floor(room / (others.length - i)))
    room -= tab.cells
  })
}

/** Shares the project header on wide screens and fits a single row on compact ones. */
export class ChatTabs extends WorkspaceSurface {
  private readonly toolbar: WorkspaceGraphic
  private readonly titles: WorkspaceGraphic
  private chats: readonly Chat[] = []
  private groups = new Map<Chat["tab"], Chat[]>()
  private splitShells = new Map<Chat["tab"], number>()
  private active?: Chat
  private others: readonly Chat[] = []
  private all: readonly Chat[] = []

  constructor(ctx: RenderContext, action: (a: WorkspaceAction) => void, private readonly images = false) {
    let pressed: Chat | undefined
    super(ctx, { height: 1, flexShrink: 0 }, target => {
      pressed = undefined
      if (target instanceof Chat && this.dragTab) pressed = target
      else action(target)
    })
    // Selecting on press would replace the destination pane before a drag begins.
    this.onMouseDrag = e => {
      if (!pressed) return
      this._ctx.setMousePointer("grabbing")
      this.dragTab?.(pressed, e.x, e.y, false)
    }
    this.onMouseDragEnd = e => {
      if (!pressed) return
      const tab = pressed
      pressed = undefined
      this._ctx.setMousePointer("auto")
      this.dragTab?.(tab, e.x, e.y, true)
    }
    this.onMouseUp = e => {
      const tab = pressed
      pressed = undefined
      if (tab && e.button === 0 && this.tabAt(e.x, e.y) === tab) action(tab)
    }
    // A right click on a tab, or on the bar, opens the same menu as "…" for that tab.
    this.secondary = (target, x, y) => {
      const chat = target instanceof Chat ? target : this.active
      return chat && { contextMenu: "tab", chat, x, y }
    }
    this.toolbar = new WorkspaceGraphic(ctx, this, images)
    this.titles = new WorkspaceGraphic(ctx, this, images)
    this.visible = true
    this.onMouseScroll = e => {
      if (!this.chats.length || (this.chats.length === 1 && this.chats[0] === this.active)) return
      if (e.scroll?.direction === "up") action("previousChat")
      if (e.scroll?.direction === "down") action("nextChat")
    }
  }

  dragTab?: (tab: Chat, x: number, y: number, commit: boolean) => void

  tabAt(x: number, y: number): Chat | undefined {
    const hit = this.hits.find(h => h.y === y && x >= h.x && x < h.x + h.cells)
    return hit?.action instanceof Chat ? hit.action : undefined
  }

  protected override destroySelf(): void {
    this.toolbar.dispose()
    this.titles.dispose()
    super.destroySelf()
  }

  sync(chats: readonly Chat[], active: Chat, other?: Chat | readonly Chat[]): void {
    this.groups.clear()
    this.splitShells.clear()
    const tabs: Chat[] = []
    for (const chat of chats) {
      if (chat.terminal) {
        const owner = chat.terminal.owner
        if (owner) this.splitShells.set(owner, (this.splitShells.get(owner) ?? 0) + 1)
        continue
      }
      const members = this.groups.get(chat.tab)
      if (members) members.push(chat)
      else this.groups.set(chat.tab, [chat])
      if (chat.tab.selectedId === chat.layoutId) tabs.push(chat)
    }
    this.chats = tabs
    this.all = chats
    this.active = tabs.find(chat => chat.tab === active.workspaceTab) ?? active
    this.others = other instanceof Chat ? [other] : other ?? []
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const { workspace: palette, type } = currentTheme()
    const background = palette["header.background"] ?? theme.bg
    const bg = color(background)
    const fg = palette["header.foreground"] ?? theme.fg
    const dim = palette["header.branch"] ?? theme.dim
    const accent = this.accent
    const selected = palette["chat.userBackground"] ?? theme.treeSelected
    const selectedInk = palette["chat.userForeground"] ?? theme.bright
    const hovered = palette["sidebar.hoverBackground"] ?? palette["composer.background"] ?? theme.panel
    const buttonSurface = palette.glass ? palette["composer.background"] ?? theme.input : background
    const hoverInk = palette["sidebar.hoverIcon"] ?? palette["header.foreground"] ?? theme.bright
    const y = this.y + Math.floor(this.height / 2)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const active = this.active
    if (!active || this.width < 1 || this.height < 1) {
      this.toolbar.hide()
      this.titles.hide()
      return
    }

    const roomy = this.height >= 3 && this.width >= 32
    const margin = roomy ? 2 : 0
    const gap = roomy ? 1 : 0
    const space = this.width - 2 * margin
    const wideButtons = roomy && space - 12 >= 18 * Math.min(this.chats.length, 2)
    const buttonWidth = wideButtons ? 5 : space >= 16 ? 3 : 1
    const tools = this.x + this.width - margin - buttonWidth
    const graphics = this.images && roomy && this.y >= this.pickerBottom
    let hint = ""
    const controlAt = (x: number, control: Control): Button => {
      const hover = this.button(x, this.y, buttonWidth, control.action, this.height)
      if (hover) hint = control.hint
      const paint = hover ? hovered : buttonSurface
      if (paint !== background) fill(buf, x, y, buttonWidth, 1, color(paint))
      const ink = hover ? hoverInk : control.action === "new" ? accent : fg
      const glyph = control.glyph.slice(0, buttonWidth)
      text(buf, x + Math.floor((buttonWidth - glyph.length) / 2), y, glyph, glyph.length, color(ink), color(paint), true)
      return { action: control.action, ink, paint }
    }
    const menu = controlAt(tools, { glyph: "…", hint: t("Tabs"), action: "tabs" })
    if (graphics) {
      const key = JSON.stringify([background, menu, palette.glass])
      this.toolbar.draw(tools, y - 1, buttonWidth, 3, key, (ctx, w, h) => {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
        drawButton(ctx, 0, h / 2, w, menu, palette.glass)
      })
    } else this.toolbar.hide()

    let x = this.x + margin
    const room = tools - x - buttonWidth
    const visible = room > 0 ? Math.min(this.chats.length, Math.max(1, Math.floor(room / (MIN_TAB + gap)))) : 0
    const index = this.chats.indexOf(active)
    const first = Math.max(0, Math.min(this.chats.length - visible, index - Math.floor(visible / 2)))
    const tabs: Tab[] = []
    for (let i = 0; i < visible; i++) {
      const chat = this.chats[first + i]!
      const members = this.groups.get(chat.tab)!
      const agents = members.reduce((n, agent) => n + 1 + (agent.latestGroup?.jobs.length ?? 0), 0)
      const shells = chat.shells.list.length + chat.tab.restoredShells.length + (this.splitShells.get(chat.tab) ?? 0)
      const group = members.length + (this.splitShells.get(chat.tab) ?? 0) > 1
      const title = group ? tabTitle(this.all, chat) : members[0]!.sidebarTitle()
      const summary = agents > 1 || shells > 0
        ? " " + t("Agents") + " " + agents + (shells ? "  ›_ " + shells : "") : ""
      const running = members.some(agent => agent.running)
      const marker = members.some(agent => agent.question) ? "?" : running ? "●" : this.others.includes(chat) ? "◫" : ""
      const close = chat === active && !running ? (roomy ? 4 : 3) : 0
      const icons = 2 + (marker ? width(marker) + 1 : 0)
      const cells = Math.min(roomy ? 48 : 24, Math.max(MIN_TAB, width(title) + width(summary) + icons + close + (roomy ? 4 : 2)))
      tabs.push({ chat, title, summary, marker, cells, running, group })
    }
    fitTabs(tabs, active, room - tabs.length * gap)
    const titles: TabImage[] = []
    for (const tab of tabs) {
      const { chat, title, marker, cells, running, group } = tab
      const focused = chat === active
      const close = focused && !running && cells >= 5 ? (roomy && cells >= 14 ? 4 : cells >= 10 ? 3 : 1) : 0
      const body = cells - close
      const summary = width(tab.summary) + 9 <= body ? tab.summary : ""
      const badge = width(summary)
      const target = focused ? body - badge : body
      const hover = this.button(x, this.y, target, chat, this.height)
      if (focused && badge) this.button(x + target, this.y, badge, "tabs", this.height)
      const closing = !!close && this.button(x + body, this.y, close, "closeChat", this.height)
      const paint = focused ? selected : hover ? hovered : background
      const back = color(paint)
      if (paint !== background) fill(buf, x, y, cells, 1, back)
      const ink = focused ? selectedInk : hover ? hoverInk : this.others.includes(chat) ? accent : dim
      const provider = usageIcon(chat.providerId)
      const providerInk = group ? ink : provider ? usageInk(provider, ink, type === "light") : accent
      const markerInk = marker === "●" ? theme.editorWarning : marker === "?" ? accent : ink
      const closeInk = closing ? theme.error : selectedInk
      if (graphics) titles.push({ title, summary, marker, markerInk, provider, providerInk, cells, ink, paint, focused, close, closeInk, group })
      const status = marker && body >= (marker === "?" ? 3 : 7) ? width(marker) + 1 : 0
      const logo = body - status >= 6 ? 2 : 0
      const label = body - badge - status - logo
      const inset = roomy && label >= width(title) + 4 ? 2 : label >= 6 ? 1 : 0
      const left = x + inset
      if (status) text(buf, left, y, marker, status, color(markerInk), back, true)
      const glyph = group ? "◫" : provider ? usageGlyphs[provider][0]!.trim() : "⚇"
      if (logo) text(buf, left + status, y, glyph, logo, color(group ? ink : providerInk), back)
      text(buf, left + status + logo, y, title, label - 2 * inset, color(ink), back, focused)
      if (badge) text(buf, x + body - badge, y, summary, badge, color(ink), back)
      if (close) {
        if (closing) hint = t("Close tab")
        text(buf, x + body + Math.floor((close - 1) / 2), y, "×", 1, color(closeInk), back)
      }
      x += cells + gap
    }
    const add = controlAt(x, { glyph: "+", hint: t("New Chat"), action: "new" })
    x += buttonWidth
    if (graphics) {
      const start = this.x + margin
      const key = JSON.stringify([background, titles, add, palette.glass])
      this.titles.draw(start, y - 1, x - start, 3, key, (ctx, w, h) => {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
        let left = 0
        for (const tab of titles) {
          drawTitle(ctx, left, h / 2, tab, tab.paint !== background ? palette.glass : undefined)
          left += (tab.cells + gap) * 9
        }
        drawButton(ctx, left, h / 2, buttonWidth * 9, add, palette.glass)
      })
    } else this.titles.hide()
    if (hint && tools - x > width(hint)) text(buf, tools - width(hint) - 1, y, hint, width(hint), color(dim), bg)
  }
}
