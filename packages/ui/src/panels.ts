// The smaller parts of the screen: activity bar, explorer, tab bar, status bar.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { FileTree } from "./file-tree"
import { fill, fit, text, width } from "./draw"
import { color, theme } from "./theme"

export const ACTIVITY_WIDTH = 3
export const SIDEBAR_WIDTH = 28

const ICONS = ["▤", "⌕", "⑂", "✦", "⇄", "⊞"]

export class ActivityBar extends Renderable {
  explorerOpen = true

  constructor(ctx: RenderContext, onExplorer: () => void) {
    super(ctx, { width: ACTIVITY_WIDTH, height: "100%" })
    this.onMouseDown = (e) => {
      if (e.y - this.y === 0) onExplorer()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    ICONS.forEach((icon, i) => {
      const active = i === 0 && this.explorerOpen
      buf.drawText(icon, this.x + 1, this.y + i * 2, color(active ? theme.bright : theme.faint), bg)
      if (active) buf.drawText("▎", this.x, this.y, color(theme.accent), bg)
    })
    if (this.height > 2) buf.drawText("⚙", this.x + 1, this.y + this.height - 1, color(theme.faint), bg)
  }
}

export class ExplorerView extends Renderable {
  tree: FileTree | null = null
  hasFocus = false
  private scrollTop = 0
  /** Rows above the tree: title and workspace name. */
  private static readonly HEADER = 2

  constructor(ctx: RenderContext, onRow: (index: number) => void) {
    super(ctx, { width: SIDEBAR_WIDTH, height: "100%" })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - ExplorerView.HEADER
      if (e.button === 0 && row >= 0) onRow(row + this.scrollTop)
    }
    this.onMouseScroll = (e) => {
      const rows = this.tree?.rows().length ?? 0
      const step = e.scroll?.direction === "up" ? -3 : 3
      this.scrollTop = Math.max(0, Math.min(Math.max(0, rows - 1), this.scrollTop + step))
      this.requestRender()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, "EXPLORER", w - 1, color(theme.fg), bg, true)
    const tree = this.tree
    if (!tree) return
    const name = tree.root.split("/").filter(Boolean).pop() ?? tree.root
    text(buf, this.x + 1, this.y + 1, `▾ ${name.toUpperCase()}`, w - 1, color(theme.fg), bg, true)

    const rows = tree.rows()
    const visible = this.height - ExplorerView.HEADER
    if (tree.selected < this.scrollTop) this.scrollTop = tree.selected
    if (tree.selected >= this.scrollTop + visible) this.scrollTop = tree.selected - visible + 1
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + ExplorerView.HEADER + i
      const selected = index === tree.selected
      const rowBg = selected ? color(this.hasFocus ? theme.treeSelectedFocused : theme.treeSelected) : bg
      fill(buf, this.x, y, w, 1, rowBg)
      const marker = row.entry.isDir ? (row.expanded ? "▾ " : "▸ ") : "  "
      const label = `${"  ".repeat(row.depth + 1)}${marker}${row.entry.name}`
      text(buf, this.x, y, label, w, color(selected ? theme.bright : theme.fg), rowBg)
    }
  }
}

export type Tab = { title: string; dirty: boolean }

export class TabBar extends Renderable {
  tabs: Tab[] = []
  activeIndex = -1
  private hits: { start: number; end: number; close: number }[] = []

  constructor(ctx: RenderContext, events: { select: (i: number) => void; close: (i: number) => void }) {
    super(ctx, { height: 1, width: "100%" })
    this.onMouseDown = (e) => {
      const x = e.x - this.x
      const i = this.hits.findIndex((h) => h.start <= x && x < h.end)
      if (i < 0) return
      if (x === this.hits[i]!.close) events.close(i)
      else events.select(i)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    fill(buf, this.x, this.y, this.width, 1, color(theme.panel))
    this.hits = []
    let x = 0
    this.tabs.forEach((tab, i) => {
      const active = i === this.activeIndex
      const bg = color(active ? theme.bg : theme.panel)
      const label = ` ${fit(tab.title, 24)} `
      const w = 1 + width(label) + 2
      if (x + w > this.width) return
      fill(buf, this.x + x, this.y, w, 1, bg)
      if (active) buf.drawText("▎", this.x + x, this.y, color(theme.accent), bg)
      buf.drawText(label, this.x + x + 1, this.y, color(active ? theme.bright : theme.tabInactive), bg)
      const close = x + 1 + width(label)
      buf.drawText(tab.dirty ? "●" : "×", this.x + close, this.y, color(tab.dirty ? theme.bright : theme.dim), bg)
      this.hits.push({ start: x, end: x + w, close })
      x += w
    })
  }
}

export type StatusMessage = { text: string; error: boolean }

export class StatusBar extends Renderable {
  workspace = ""
  message: StatusMessage | null = null
  rightItems: string[] = []

  constructor(ctx: RenderContext) {
    super(ctx, { height: 1, width: "100%" })
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    fill(buf, this.x, this.y, this.width, 1, bg)
    const rightText = this.rightItems.map((s) => ` ${s} `).join("")
    const rightWidth = width(rightText)
    let x = this.x
    x += text(buf, x, this.y, ` ${this.workspace} `, this.width - rightWidth, color(theme.bright), color(theme.treeSelectedFocused))
    if (this.message) {
      const fg = color(this.message.error ? theme.error : theme.fg)
      text(buf, x + 1, this.y, this.message.text, this.width - rightWidth - (x - this.x) - 2, fg, bg)
    }
    if (rightWidth < this.width) buf.drawText(rightText, this.x + this.width - rightWidth, this.y, color(theme.fg), bg)
  }
}
