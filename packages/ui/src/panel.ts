// The panel under the editor (VS Code's bottom panel). It shows one tab at
// a time; PROBLEMS is the first tab, and others can be added.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width } from "./draw"
import { color, theme } from "./theme"

/** Rows of the panel with its title row. */
export const PANEL_HEIGHT = 10

/** One tab of the panel. */
export interface PanelContent {
  readonly id: string
  readonly title: string
  /** A count after the title; 0 shows none. */
  badge(): number
  /** Draws the content; returns where the cursor goes, if anywhere. */
  draw(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, focused: boolean): { x: number; y: number } | null
}

export type PanelEvents = {
  /** A click on a row of the active tab's content, from 0. */
  click: (row: number) => void
  select: (id: string) => void
  close: () => void
}

export class PanelView extends Renderable {
  tabs: PanelContent[] = []
  activeId = ""
  hasFocus = false
  private hits: { start: number; end: number; id: string }[] = []

  constructor(ctx: RenderContext, events: PanelEvents) {
    super(ctx, { height: PANEL_HEIGHT, width: "100%", visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - 1
      if (row >= 0) return events.click(row)
      const x = e.x - this.x
      if (x >= this.width - 3) return events.close()
      const hit = this.hits.find((h) => h.start <= x && x < h.end)
      if (hit) events.select(hit.id)
    }
  }

  active(): PanelContent | undefined {
    return this.tabs.find((t) => t.id === this.activeId) ?? this.tabs[0]
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x, this.y, this.width, 1, color(theme.border))
    const active = this.active()
    this.hits = []
    let x = 1
    for (const tab of this.tabs) {
      const badge = tab.badge()
      const label = `${tab.title}${badge > 0 ? ` ${badge}` : ""}`
      const on = tab === active
      text(buf, this.x + x, this.y, label, this.width - x - 4, color(on ? theme.bright : theme.dim), color(theme.border), on)
      this.hits.push({ start: x, end: x + width(label), id: tab.id })
      x += width(label) + 3
    }
    buf.drawText("×", this.x + this.width - 2, this.y, color(theme.dim), color(theme.border))
    const cursor = active?.draw(buf, this.x, this.y + 1, this.width, this.height - 1, this.hasFocus) ?? null
    if (cursor && this.hasFocus) this._ctx.setCursorPosition(cursor.x + 1, cursor.y + 1, true)
  }
}
