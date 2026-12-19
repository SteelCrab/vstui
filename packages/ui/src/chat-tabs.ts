import type { OptimizedBuffer, RenderContext } from "@opentui/core"
import { WorkspaceSurface, type Chat, type WorkspaceAction } from "./agent-workspace"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"

type Control = { glyph: string; hint: string; action: WorkspaceAction }

/** One fixed row. A full tab list remains reachable when labels no longer fit. */
export class ChatTabs extends WorkspaceSurface {
  private chats: readonly Chat[] = []
  private active?: Chat
  private other?: Chat

  constructor(ctx: RenderContext, action: (a: WorkspaceAction) => void) {
    super(ctx, { height: 1, flexShrink: 0 }, action)
    this.visible = true
    this.onMouseScroll = e => {
      if (this.chats.length < 2) return
      if (e.scroll?.direction === "up") action("previousChat")
      if (e.scroll?.direction === "down") action("nextChat")
    }
  }

  sync(chats: readonly Chat[], active: Chat, other?: Chat): void {
    this.chats = chats
    this.active = active
    this.other = other
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    const palette = currentTheme().workspace
    const bg = color(palette["header.background"] ?? theme.bg)
    const fg = color(palette["header.foreground"] ?? theme.fg)
    const dim = color(palette["header.branch"] ?? theme.dim)
    const accent = color(this.accent)
    const selected = color(theme.treeSelected)
    const y = this.y
    fill(buf, this.x, y, this.width, 1, bg)
    const active = this.active
    if (!active || !this.chats.length || this.width < 1) return

    const controls: Control[] = [
      { glyph: "+", hint: t("New Chat"), action: "new" },
      this.other ? { glyph: "▣", hint: t("Single View"), action: "unsplit" }
        : { glyph: "◫", hint: t("Split Chat"), action: "split" },
    ]
    if (this.chats.length > 1) controls.push({ glyph: "▾", hint: t("Tabs"), action: "tabs" })
    const count = Math.min(controls.length, this.width - 1)
    const buttonWidth = this.width >= count * 3 + 6 ? 3 : 1
    const room = this.width - count * buttonWidth
    let hint = ""
    const tools = this.x + room
    for (let i = 0; i < count; i++) {
      const x = tools + i * buttonWidth
      const control = controls[i]!
      const hover = this.button(x, y, buttonWidth, control.action)
      if (hover) {
        hint = control.hint
        fill(buf, x, y, buttonWidth, 1, selected)
      }
      text(buf, x + Math.floor(buttonWidth / 2), y, control.glyph, 1, hover ? accent : fg, hover ? selected : bg, true)
    }

    const blank = this.chats.length === 1 && !active.entries.length && !active.input.text
    const visible = Math.min(this.chats.length, Math.max(1, Math.floor(room / 12)))
    const index = this.chats.indexOf(active)
    const first = Math.max(0, Math.min(this.chats.length - visible, index - Math.floor(visible / 2)))
    const cells = Math.min(24, Math.floor(room / visible))
    let x = this.x
    for (let i = 0; !blank && i < visible; i++) {
      const chat = this.chats[first + i]!
      const focused = chat === active
      const close = focused && !chat.running && cells >= 3 ? (cells >= 8 ? 3 : 1) : 0
      const body = cells - close
      const hover = this.button(x, y, body, chat)
      const closing = !!close && this.button(x + body, y, close, "closeChat")
      const back = focused || hover ? selected : bg
      const ink = focused || hover ? fg : chat === this.other ? accent : dim
      fill(buf, x, y, cells, 1, back)
      const inset = body >= 8 ? 1 : 0
      const marker = body >= 7 ? (chat.running ? "● " : chat === this.other ? "◫ " : "") : ""
      const title = closing ? t("Close tab") : chat.entries.length ? chat.title() : t("New Chat")
      text(buf, x + inset, y, marker + title, body - 2 * inset, ink, back, focused)
      if (close) text(buf, x + body + Math.floor(close / 2), y, "×", 1, closing ? color(theme.error) : dim, back)
      x += cells
    }
    if (hint && tools - x > width(hint)) text(buf, tools - width(hint) - 1, y, hint, width(hint), dim, bg)
  }
}
