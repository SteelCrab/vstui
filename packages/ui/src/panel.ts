// The panel under the editor (VS Code's bottom panel). It shows one tab at
// a time; PROBLEMS is the first tab, and others can be added.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width } from "./draw"
import { color, theme } from "./theme"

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
  private hits: Hit[] = []
  private actionHits: Hit[] = []

  constructor(ctx: RenderContext, events: PanelEvents) {
    super(ctx, { height: PANEL_HEIGHT, width: "100%", visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - 1
      if (row >= 0) return events.click(row)
      const x = e.x - this.x
      if (x >= this.width - 3) return events.close()
      const action = this.actionHits.find((h) => h.start <= x && x < h.end)
      if (action) return events.action(action.id)
      const hit = this.hits.find((h) => h.start <= x && x < h.end)
      if (hit) events.select(hit.id)
    }
    this.onMouseScroll = (e) => {
      const dir = e.scroll?.direction
      const row = e.y - this.y - 1
      if ((dir === "up" || dir === "down") && row >= 0) events.scroll(dir === "up" ? -1 : 1, row, e.x - this.x)
    }
  }

  active(): PanelContent | undefined {
    return this.tabs.find((t) => t.id === this.activeId) ?? this.tabs[0]
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    // As in VS Code the title row is on the panel's background; there is
    // no row for panel.border's line.
    const bg = color(theme.panelBg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const active = this.active()
    this.hits = []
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
    buf.drawText("×", this.x + this.width - 2, this.y, color(theme.panelTitleInactive), bg)
    const cursor = active?.draw(buf, this.x, this.y + 1, this.width, this.height - 1, this.hasFocus) ?? null
    if (!this.hasFocus) return
    if (cursor) this._ctx.setCursorPosition(cursor.x + 1, cursor.y + 1, true)
    else this._ctx.setCursorPosition(0, 0, false)
  }

  /** Draws the actions right-aligned before ×, if they fit after the tabs. */
  private drawActions(buf: OptimizedBuffer, actions: PanelAction[], tabsEnd: number): void {
    this.actionHits = []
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
