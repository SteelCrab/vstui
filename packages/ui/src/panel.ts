// The editor's bottom panel and the separate terminal tabs under a chat.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"

/** Rows of the panel with its title row. */
export const PANEL_HEIGHT = 10

/** An item a tab shows at the right of the title row, such as a terminal. */
export type PanelAction = { id: string; label: string; active: boolean }

/** One tab of the panel. */
export interface PanelContent {
  readonly id: string
  readonly title: string
  /** A count after the title; 0 shows none. */
  badge(): number
  /** Items at the right of the title row while the tab shows. */
  actions?(): PanelAction[]
  /** Draws the content; returns where the cursor goes, if anywhere. */
  draw(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, focused: boolean): { x: number; y: number } | null
}

export type PanelEvents = {
  /** A click on a row of the active tab's content, from 0. */
  click: (row: number) => void
  select: (id: string) => void
  close: () => void
  /** A wheel step (-1 up, 1 down) on a cell of the active tab's content. */
  scroll: (direction: number, row: number, col: number) => void
  /** A click on one of the active tab's `actions`. */
  action: (id: string) => void
}

type Hit = { start: number; end: number; id: string }

export class PanelView extends Renderable {
  tabs: PanelContent[] = []
  activeId = ""
  hasFocus = false
  /** A standalone terminal group shares the screen renderer with the editor
   * panel, but has its own session list instead of the editor's tab row. */
  sessionStrip?: () => PanelAction[]
  private sessionCount = 0
  private hits: Hit[] = []
  private actionHits: Hit[] = []

  constructor(ctx: RenderContext, events: PanelEvents) {
    super(ctx, { height: PANEL_HEIGHT, width: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (this.sessionStrip && e.button !== 0) return
      const row = e.y - this.y - 1
      if (row >= 0) return events.click(row)
      const x = e.x - this.x
      const action = this.actionHits.find((h) => h.start <= x && x < h.end)
      if (action) return events.action(action.id)
      if (this.sessionStrip && !this.sessionCount) return
      if (x >= this.width - 3) return events.close()
      const hit = this.hits.find((h) => h.start <= x && x < h.end)
      if (hit) events.select(hit.id)
    }
    this.onMouseScroll = (e) => {
      const dir = e.scroll?.direction
      const row = e.y - this.y - 1
      if (row < 0 && this.sessionCount > 1 && (dir === "up" || dir === "down")) {
        return events.action(dir === "up" ? "previous" : "next")
      }
      if ((dir === "up" || dir === "down") && row >= 0) events.scroll(dir === "up" ? -1 : 1, row, e.x - this.x)
    }
  }

  active(): PanelContent | undefined {
    return this.tabs.find((t) => t.id === this.activeId) ?? this.tabs[0]
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panelBg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const active = this.active()
    this.hits = []
    this.actionHits = []
    const sessions = this.sessionStrip?.()
    this.sessionCount = sessions?.length ?? 0
    if (sessions) {
      this.drawSessions(buf, this.height === 1 ? ">_" : active?.title ?? "", sessions)
      if (!sessions.length) return
    } else {
      this.drawTabs(buf, active)
      if (this.width >= 4) buf.drawText("×", this.x + this.width - 2, this.y, color(theme.panelTitleInactive), bg)
    }
    if (this.height <= 1) return
    const cursor = active?.draw(buf, this.x, this.y + 1, this.width, this.height - 1, this.hasFocus) ?? null
    if (!this.hasFocus) return
    if (cursor) this._ctx.setCursorPosition(cursor.x + 1, cursor.y + 1, true)
    else this._ctx.setCursorPosition(0, 0, false)
  }

  private drawTabs(buf: OptimizedBuffer, active?: PanelContent): void {
    const bg = color(theme.panelBg)
    let x = 1
    for (const tab of this.tabs) {
      const badge = tab.badge()
      const label = `${tab.title}${badge > 0 ? ` ${badge}` : ""}`
      const on = tab === active
      text(buf, this.x + x, this.y, label, this.width - x - 4, color(on ? theme.panelTitleActive : theme.panelTitleInactive), bg, on)
      this.hits.push({ start: x, end: x + width(label), id: tab.id })
      x += width(label) + 3
    }
    this.drawActions(buf, active?.actions?.() ?? [], x)
  }

  private drawSessions(buf: OptimizedBuffer, title: string, sessions: PanelAction[]): void {
    if (this.width < 1) return
    const palette = currentTheme().workspace
    const bg = color(palette["composer.background"] ?? theme.tabsBg)
    const ink = color(palette["composer.foreground"] ?? theme.panelTitleActive)
    const muted = color(palette["composer.placeholder"] ?? theme.panelTitleInactive)
    fill(buf, this.x, this.y, this.width, 1, bg)
    const action = (id: string, start: number, size: number) => this.actionHits.push({ id, start, end: start + size })
    const button = (id: string, glyph: string, start: number, size: number) => {
      action(id, start, size)
      text(buf, this.x + start + Math.floor(size / 2), this.y, glyph, 1, id === "new" ? color(theme.accent) : ink, bg, true)
    }
    if (!sessions.length) {
      const label = ">_ " + t("Terminal")
      const name = this.width >= width(label) + 4 ? label : this.width >= 5 ? ">_" : ""
      const size = name ? width(name) + 2 : 0
      if (name) {
        text(buf, this.x + 1, this.y, name, size - 2, ink, bg, true)
        action("new", 0, size)
      }
      button("new", "+", size, Math.min(3, this.width - size))
      return
    }
    if (this.width >= 4) buf.drawText(this.height === 1 ? "▴" : "−", this.x + this.width - 2, this.y, muted, bg)
    const available = this.width >= 4 ? this.width - 3 : this.width
    if (available === 1) return button("list", "▾", 0, 1)
    const cell = available >= 20 ? 3 : available >= 14 ? 2 : 1
    const tools = [["list", "▾"], ["rename", "✎"], ["kill", "⊗"]] as const
    const buttons = tools.slice(0, this.width >= 60 ? 2 : Math.floor(available / cell) - 1)
    // Reserve space for + here, but draw it against the last visible tab.
    const right = available - (buttons.length + 1) * cell
    buttons.forEach(([id, glyph], i) => button(id, glyph, right + (i + 1) * cell, cell))
    let x = 0
    if (right >= width(title) + 11) {
      x = width(title) + 3
      text(buf, this.x + 1, this.y, title, x - 2, muted, bg, true)
      action("list", 0, x)
    }
    if (x >= right) return button("new", "+", x, cell)
    // Keep the active shell on screen as the group grows. The picker always
    // includes all sessions, even when only the active label fits.
    const count = Math.min(sessions.length, Math.max(1, Math.floor((right - x) / 10)))
    const active = sessions.findIndex(item => item.active)
    const first = Math.max(0, Math.min(active - Math.floor(count / 2), sessions.length - count))
    const slot = Math.floor((right - x) / count)
    const close = this.width >= 60 && slot >= 10 ? 2 : 0
    const marker = close && slot >= 14 && this.height > 1 ? ">_ " : ""
    for (const item of sessions.slice(first, first + count)) {
      const label = marker + item.label
      const size = Math.min(width(label) + 2 + close, slot)
      const pad = size >= 5 ? 1 : 0
      const back = item.active ? color(theme.treeSelected) : bg
      if (item.active) fill(buf, this.x + x, this.y, size, 1, back)
      text(buf, this.x + x + pad, this.y, label, size - pad * 2 - close, item.active ? ink : muted, back, item.active)
      action(item.id, x, size - close)
      if (close) {
        const at = x + size - close
        text(buf, this.x + at, this.y, "×", 1, item.active ? ink : muted, back)
        action("close:" + item.id, at, close)
      }
      x += size
    }
    button("new", "+", x, cell)
  }

  /** Draws the actions right-aligned before ×, if they fit after the tabs. */
  private drawActions(buf: OptimizedBuffer, actions: PanelAction[], tabsEnd: number): void {
    const total = actions.reduce((sum, a) => sum + width(a.label), 0) + 2 * Math.max(0, actions.length - 1)
    let x = this.width - 4 - total
    if (actions.length === 0 || x < tabsEnd) return
    for (const action of actions) {
      const fg = color(action.active ? theme.panelTitleActive : theme.panelTitleInactive)
      buf.drawText(action.label, this.x + x, this.y, fg, color(theme.panelBg), action.active ? 1 : 0)
      this.actionHits.push({ start: x, end: x + width(action.label), id: action.id })
      x += width(action.label) + 2
    }
  }
}
