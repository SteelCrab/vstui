import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import { WorkspaceSurface, type Chat, type WorkspaceAction } from "./agent-workspace"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { RoundedEnds } from "./rounded-ends"
import { color, currentTheme, theme } from "./theme"

type Control = { glyph: string; hint: string; action: WorkspaceAction }
type Tab = { chat: Chat; label: string; cells: number }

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
  private readonly edges: RoundedEnds
  private chats: readonly Chat[] = []
  private active?: Chat
  private other?: Chat
  terminal: "active" | "hidden" | undefined

  constructor(ctx: RenderContext, action: (a: WorkspaceAction) => void, images = false) {
    super(ctx, { height: 1, flexShrink: 0 }, action)
    this.edges = new RoundedEnds(ctx, this, images)
    this.visible = true
    this.onMouseScroll = e => {
      if (this.chats.length < 2) return
      if (e.scroll?.direction === "up") action("previousChat")
      if (e.scroll?.direction === "down") action("nextChat")
    }
  }

  protected override destroySelf(): void {
    this.edges.dispose()
    super.destroySelf()
  }

  sync(chats: readonly Chat[], active: Chat, other?: Chat): void {
    this.chats = chats
    this.active = active
    this.other = other
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const background = palette["header.background"] ?? theme.bg
    const bg = color(background)
    const fg = color(palette["header.foreground"] ?? theme.fg)
    const dim = color(palette["header.branch"] ?? theme.dim)
    const accent = color(this.accent)
    const selected = palette["chat.userBackground"] ?? theme.treeSelected
    const selectedInk = color(palette["chat.userForeground"] ?? theme.bright)
    const hovered = palette["sidebar.hoverBackground"] ?? palette["composer.background"] ?? theme.panel
    const buttonSurface = palette["composer.background"] ?? theme.input
    const hoverInk = color(palette["sidebar.hoverIcon"] ?? palette["header.foreground"] ?? theme.bright)
    const y = this.y + Math.floor(this.height / 2)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const active = this.active
    if (!active || !this.chats.length || this.width < 1 || this.height < 1) return this.edges.finish()

    const controls: Control[] = [
      { glyph: "+", hint: t("Open"), action: "addTab" },
      { glyph: this.other ? "▣" : "◫", hint: t("Split Chat"), action: "splitMenu" },
    ]
    if (this.terminal) controls.unshift({ glyph: ">_", hint: t("Terminal"), action: "terminal" })
    if (this.chats.length > 1) controls.push({ glyph: "▾", hint: t("Tabs"), action: "tabs" })
    const roomy = this.height >= 3 && this.width >= 32
    // Only the ends are images. Leave the middle cells free for text and icons.
    const surface = (x: number, cells: number, paint: string) => {
      const back = color(paint)
      fill(buf, x, y, cells, 1, back)
      if (roomy && cells >= 5 && this.y >= this.pickerBottom &&
          this.edges.draw(x, y - 1, cells, 3, paint, background, true)) {
        const inside = cells - 4
        text(buf, x + 2, y - 1, "▄".repeat(inside), inside, back, bg)
        text(buf, x + 2, y + 1, "▀".repeat(inside), inside, back, bg)
      }
    }

    const margin = roomy ? 2 : 0
    const gap = roomy ? 1 : 0
    const count = Math.min(controls.length, this.width - 1)
    const buttonWidth = roomy && this.width >= 48 ? (this.terminal ? 6 : 5) : this.width >= count * 3 + 6 ? 3 : 1
    const buttonGap = buttonWidth >= 5 ? 1 : 0
    const tools = this.x + this.width - margin - count * buttonWidth - (count - 1) * buttonGap
    let hint = ""
    for (let i = 0; i < count; i++) {
      const x = tools + i * (buttonWidth + buttonGap)
      const control = controls[i]!
      const hover = this.button(x, this.y, buttonWidth, control.action, this.height)
      if (hover) hint = control.hint
      const on = control.action === "terminal" && this.terminal === "active"
      const paint = on ? selected : hover ? hovered : buttonWidth >= 5 ? buttonSurface : background
      if (paint !== background) surface(x, buttonWidth, paint)
      const ink = on ? selectedInk : hover ? hoverInk : roomy && control.action === "addTab" ? accent : fg
      const glyph = control.glyph.slice(0, buttonWidth)
      text(buf, x + Math.floor((buttonWidth - glyph.length) / 2), y, glyph, glyph.length, ink, color(paint), true)
    }

    const blank = this.chats.length === 1 && !active.entries.length && !active.input.text
    let x = this.x + margin
    const room = tools - x
    const visible = Math.min(this.chats.length, Math.max(1, Math.floor(room / (12 + gap))))
    const index = this.chats.indexOf(active)
    const first = Math.max(0, Math.min(this.chats.length - visible, index - Math.floor(visible / 2)))
    const limit = Math.floor(room / visible) - gap
    const tabs: Tab[] = []
    for (let i = 0; !blank && i < visible; i++) {
      const chat = this.chats[first + i]!
      const title = chat.entries.length ? chat.title() : t("New Chat")
      const marker = limit >= 10 ? (chat.running ? "● " : chat === this.other ? "◫ " : "") : ""
      const label = marker + title
      const padding = chat === active ? 8 : 4
      const cells = roomy ? Math.min(48, Math.max(12, width(label) + padding)) : Math.min(24, limit)
      tabs.push({ chat, label, cells })
    }
    if (roomy) fitTabs(tabs, active, room - tabs.length * gap)
    for (const { chat, label, cells } of tabs) {
      const focused = chat === active && this.terminal !== "active"
      const close = focused && !chat.running && cells >= 3 ? (roomy ? 4 : cells >= 8 ? 3 : 1) : 0
      const body = cells - close
      const hover = this.button(x, this.y, body, chat, this.height)
      const closing = !!close && this.button(x + body, this.y, close, "closeChat", this.height)
      const paint = focused ? selected : hover ? hovered : background
      if (paint !== background) surface(x, cells, paint)
      const back = color(paint)
      const ink = focused ? selectedInk : hover ? hoverInk : chat === this.other ? accent : dim
      const inset = roomy ? 2 : body >= 8 ? 1 : 0
      const left = roomy && focused ? 3 : inset
      const right = roomy && close ? 1 : left
      text(buf, x + left, y, label, body - left - right, ink, back, focused)
      if (close) {
        if (closing) hint = t("Close tab")
        text(buf, x + body + Math.floor((close - 1) / 2), y, "×", 1, closing ? color(theme.error) : selectedInk, back)
      }
      x += cells + gap
    }
    this.edges.finish()
    if (hint && tools - x > width(hint)) text(buf, tools - width(hint) - 1, y, hint, width(hint), dim, bg)
  }
}
