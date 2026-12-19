import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import { WorkspaceSurface, Chat, type WorkspaceAction } from "./agent-workspace"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { fitGraphicText, font, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"

type Tool = "addTab" | "splitMenu" | "terminal" | "tabs"
type Control = { glyph: string; hint: string; action: Tool }
type Tab = { chat: Chat; title: string; marker: string; cells: number }
type TabImage = Omit<Tab, "chat"> & { ink: string; paint: string; focused: boolean; close: number; closeInk: string }

function icon(ctx: SKRSContext2D, action: Tool | "closeChat", x: number, y: number, ink: string, split = false): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = ink
  ctx.lineWidth = 3
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.beginPath()
  switch (action) {
    case "addTab":
      ctx.moveTo(-10, 0)
      ctx.lineTo(10, 0)
      ctx.moveTo(0, -10)
      ctx.lineTo(0, 10)
      break
    case "splitMenu":
      ctx.lineWidth = 2.5
      ctx.roundRect(-11, -9, 22, 18, 3)
      ctx.moveTo(0, -9)
      ctx.lineTo(0, 9)
      if (split) {
        ctx.fillStyle = ink
        ctx.fillRect(1, -8, 9, 16)
      }
      break
    case "terminal":
      ctx.moveTo(-10, -7)
      ctx.lineTo(-3, 0)
      ctx.lineTo(-10, 7)
      ctx.moveTo(1, 7)
      ctx.lineTo(10, 7)
      break
    case "tabs":
      ctx.moveTo(-9, -4)
      ctx.lineTo(0, 5)
      ctx.lineTo(9, -4)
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

function drawTitle(ctx: SKRSContext2D, x: number, y: number, tab: TabImage, glass?: string): void {
  const w = tab.cells * 9
  const body = w - tab.close * 9
  surfaceBox(ctx, x, y - 20, w, 40, 16, tab.paint, glass)
  ctx.font = font(17, tab.focused ? 650 : 500)
  ctx.fillStyle = tab.ink
  const marker = tab.marker ? 24 : 0
  const room = body - marker - 18
  const title = fitGraphicText(ctx, tab.title, room * 1.12)
  const start = x + (body - marker - Math.min(room, ctx.measureText(title).width)) / 2 + (tab.close ? 4 : 0)
  if (tab.marker === "● ") {
    ctx.beginPath()
    ctx.arc(start + 8, y, 5, 0, 2 * Math.PI)
    ctx.fill()
  } else if (tab.marker) {
    ctx.save()
    ctx.translate(start + 8, y)
    ctx.scale(0.72, 0.72)
    icon(ctx, tab.marker === "›_ " ? "terminal" : "splitMenu", 0, 0, tab.ink)
    ctx.restore()
  }
  ctx.fillText(title, start + marker, y, room)
  if (tab.close) icon(ctx, "closeChat", x + body + tab.close * 4.5, y, tab.closeInk)
}

/** Give the active title first choice, then share leftover space among
 * longer titles once the short ones have their natural width. */
function fitTabs(tabs: Tab[], active: Chat, room: number): void {
  const current = tabs.find(tab => tab.chat === active)
  if (current) {
    current.cells = Math.min(current.cells, room - 12 * (tabs.length - 1))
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
  private terminalPanes = false
  private active?: Chat
  private others: readonly Chat[] = []
  terminal: "active" | "hidden" | "ready" | undefined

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
    this.toolbar = new WorkspaceGraphic(ctx, this, images)
    this.titles = new WorkspaceGraphic(ctx, this, images)
    this.visible = true
    this.onMouseScroll = e => {
      if (this.chats.length < 2) return
      if (this.terminalPanes && this.active) {
        const delta = e.scroll?.direction === "up" ? -1 : e.scroll?.direction === "down" ? 1 : 0
        const index = this.chats.indexOf(this.active)
        if (delta) action(this.chats[index < 0 ? 0 : (index + delta + this.chats.length) % this.chats.length]!)
        return
      }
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
    // Split-only PTYs are reached through their pane or the project tree.
    this.terminalPanes = chats.some(chat => !!chat.terminal)
    this.chats = this.terminalPanes ? chats.filter(chat => !chat.terminal) : chats
    this.active = active
    this.others = other instanceof Chat ? [other] : other ?? []
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const background = palette["header.background"] ?? theme.bg
    const bg = color(background)
    const fg = palette["header.foreground"] ?? theme.fg
    const dim = palette["header.branch"] ?? theme.dim
    const accent = this.accent
    const selected = palette["chat.userBackground"] ?? theme.treeSelected
    const selectedInk = palette["chat.userForeground"] ?? theme.bright
    const hovered = palette["sidebar.hoverBackground"] ?? palette["composer.background"] ?? theme.panel
    const buttonSurface = palette["composer.background"] ?? theme.input
    const hoverInk = palette["sidebar.hoverIcon"] ?? palette["header.foreground"] ?? theme.bright
    const y = this.y + Math.floor(this.height / 2)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const active = this.active
    if (!active || this.width < 1 || this.height < 1) {
      this.toolbar.hide()
      this.titles.hide()
      return
    }

    const split = this.others.length > 0
    const controls: Control[] = [
      { glyph: "+", hint: t("Open"), action: "addTab" },
      { glyph: split ? "▣" : "◫", hint: t("Split Chat"), action: "splitMenu" },
    ]
    if (this.terminal) controls.unshift({ glyph: ">_", hint: t("Terminal"), action: "terminal" })
    if (this.chats.length > 1 || this.terminalPanes) controls.push({ glyph: "▾", hint: t("Tabs"), action: "tabs" })
    const roomy = this.height >= 3 && this.width >= 32
    const margin = roomy ? 2 : 0
    const gap = roomy ? 1 : 0
    const count = Math.min(controls.length, this.width - 1)
    const buttonWidth = roomy && this.width >= 48 ? (this.terminal ? 6 : 5) : this.width >= count * 3 + 6 ? 3 : 1
    const buttonGap = buttonWidth >= 5 ? 1 : 0
    const tools = this.x + this.width - margin - count * buttonWidth - (count - 1) * buttonGap
    const graphics = this.images && roomy && this.y >= this.pickerBottom
    const buttons: { action: Tool; ink: string; paint: string }[] = []
    let hint = ""
    for (let i = 0; i < count; i++) {
      const x = tools + i * (buttonWidth + buttonGap)
      const control = controls[i]!
      const hover = this.button(x, this.y, buttonWidth, control.action, this.height)
      if (hover) hint = control.hint
      const on = control.action === "terminal" && this.terminal === "active"
      const paint = on ? selected : hover ? hovered : buttonWidth >= 5 ? buttonSurface : background
      if (paint !== background) fill(buf, x, y, buttonWidth, 1, color(paint))
      const ink = on ? selectedInk : hover ? hoverInk : roomy && control.action === "addTab" ? accent : fg
      if (graphics) buttons.push({ action: control.action, ink, paint })
      const glyph = control.glyph.slice(0, buttonWidth)
      text(buf, x + Math.floor((buttonWidth - glyph.length) / 2), y, glyph, glyph.length, color(ink), color(paint), true)
    }
    if (graphics && buttonWidth >= 5) {
      const key = JSON.stringify([background, split, buttons, palette.glass])
      this.toolbar.draw(tools, y - 1, this.x + this.width - margin - tools, 3, key, (ctx, w, h) => {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
        for (const [i, button] of buttons.entries()) {
          const left = i * (buttonWidth + buttonGap) * 9
          const size = buttonWidth * 9
          surfaceBox(ctx, left, h / 2 - 20, size, 40, 14, button.paint, palette.glass)
          icon(ctx, button.action, left + size / 2, h / 2, button.ink, split)
        }
      })
    } else this.toolbar.hide()

    const blank = this.chats.length === 1 && !this.terminalPanes && !active.hasContent && !active.shells.current()
    let x = this.x + margin
    const room = tools - x
    const visible = Math.min(this.chats.length, Math.max(1, Math.floor(room / (12 + gap))))
    const index = this.chats.indexOf(active)
    const first = Math.max(0, Math.min(this.chats.length - visible, index - Math.floor(visible / 2)))
    const limit = Math.floor(room / Math.max(1, visible)) - gap
    const tabs: Tab[] = []
    for (let i = 0; !blank && i < visible; i++) {
      const chat = this.chats[first + i]!
      const title = chat.customTitle || chat.terminal || chat.entries.length ? chat.title() : t("New Chat")
      const marker = chat.question ? "? " : limit >= 10 ? (chat.running ? "● " : chat.shells.current() ? "›_ " : this.others.includes(chat) ? "◫ " : "") : ""
      const padding = chat === active ? 8 : 4
      const cells = roomy ? Math.min(48, Math.max(12, width(marker + title) + padding)) : Math.min(24, limit)
      tabs.push({ chat, title, marker, cells })
    }
    if (roomy) fitTabs(tabs, active, room - tabs.length * gap)
    const titles: TabImage[] = []
    for (const { chat, title, marker, cells } of tabs) {
      const focused = chat === active
      const close = focused && !chat.running && cells >= 3 ? (roomy ? 4 : cells >= 8 ? 3 : 1) : 0
      const body = cells - close
      const hover = this.button(x, this.y, body, chat, this.height)
      const closing = !!close && this.button(x + body, this.y, close, "closeChat", this.height)
      const paint = focused ? selected : hover ? hovered : background
      const back = color(paint)
      if (paint !== background) fill(buf, x, y, cells, 1, back)
      const ink = focused ? selectedInk : hover ? hoverInk : this.others.includes(chat) ? accent : dim
      const inset = roomy ? 2 : body >= 8 ? 1 : 0
      const left = roomy && focused ? 3 : inset
      const right = roomy && close ? 1 : left
      const closeInk = closing ? theme.error : selectedInk
      if (graphics) titles.push({ title, marker, cells, ink, paint, focused, close, closeInk })
      text(buf, x + left, y, marker + title, body - left - right, color(ink), back, focused)
      if (close) {
        if (closing) hint = t("Close tab")
        text(buf, x + body + Math.floor((close - 1) / 2), y, "×", 1, color(closeInk), back)
      }
      x += cells + gap
    }
    if (titles.length) {
      const start = this.x + margin
      const key = JSON.stringify([background, titles, palette.glass])
      this.titles.draw(start, y - 1, x - start - gap, 3, key, (ctx, w, h) => {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
        let left = 0
        for (const tab of titles) {
          drawTitle(ctx, left, h / 2, tab, tab.paint !== background ? palette.glass : undefined)
          left += (tab.cells + gap) * 9
        }
      })
    } else this.titles.hide()
    if (hint && tools - x > width(hint)) text(buf, tools - width(hint) - 1, y, hint, width(hint), color(dim), bg)
  }
}
