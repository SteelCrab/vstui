// The smaller parts of the screen: activity bar, explorer, tab bar, status bar.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { ChangeKind } from "@vstui/protocol"
import type { FileTree } from "./file-tree"
import { fill, fit, text, width } from "./draw"
import { changeColor, changeLetter } from "./scm-view"
import { color, theme } from "./theme"

/** The accent bar, an icon four cells wide, and a margin. */
export const ACTIVITY_WIDTH = 6
export const SIDEBAR_WIDTH = 28

export type SidebarView = "explorer" | "search" | "scm" | "agents" | "remote" | "extensions"
export type ActivityItem = SidebarView | "settings"

/** The views in activity bar order. */
export const SIDEBAR_VIEWS: SidebarView[] = ["explorer", "search", "scm", "agents", "remote", "extensions"]

export const VIEW_TITLES: Record<SidebarView, string> = {
  explorer: "EXPLORER",
  search: "SEARCH",
  scm: "SOURCE CONTROL",
  agents: "AGENTS",
  remote: "REMOTE",
  extensions: "EXTENSIONS",
}

/** VS Code's own icons (codicons) as a Nerd Font has them, and plain
 * symbols for terminals without a Nerd Font. A terminal draws such a glyph
 * in one cell, so it is small: the activity bar draws `ART` instead. */
const GLYPHS: Record<"nerd" | "unicode", Record<ActivityItem, string>> = {
  nerd: {
    explorer: "\ueaf0",
    search: "\uea6d",
    scm: "\uea68",
    agents: "\ueb08",
    remote: "\ueb39",
    extensions: "\ueae6",
    settings: "\ueb51",
  },
  unicode: { explorer: "▤", search: "⌕", scm: "⑂", agents: "✦", remote: "⇄", extensions: "⊞", settings: "⚙" },
}

/** The activity bar icons as 8×8 dot bitmaps (`#` a dot), after VS Code's. */
const BITMAPS: Record<ActivityItem, string[]> = {
  // prettier-ignore
  explorer: [".####...", ".#..##..", ".#..#.#.", ".#..####", ".#.....#", ".#.....#", ".#.....#", ".#######"],
  // prettier-ignore
  search: [".####...", "#....#..", "#....#..", "#....#..", "#....#..", ".#####..", ".....##.", "......##"],
  // prettier-ignore
  scm: ["##...##.", "##...##.", ".#....#.", ".#....#.", ".#...#..", ".####...", "##......", "##......"],
  // prettier-ignore
  agents: ["...#....", "...#....", "..###...", "#######.", "..###...", "...#....", "...#....", "........"],
  // prettier-ignore
  remote: ["########", "#......#", "#......#", "#......#", "########", "...##...", "..####..", "........"],
  // prettier-ignore
  extensions: [".....###", "###..###", "###..###", "###.....", "........", "###.###.", "###.###.", "###.###."],
  // prettier-ignore
  settings: ["...##...", ".######.", ".##..##.", "###..###", "###..###", ".##..##.", ".######.", "...##..."],
}

/** Braille dot bits by column and row in a cell (2×4 dots). */
const DOT_BITS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
]

/** An 8×8 bitmap as two lines of four braille cells: an icon a terminal
 * draws four cells wide whatever its font, where an icon glyph gets one. */
export function braille(bitmap: string[]): [string, string] {
  const line = (top: number) => {
    let out = ""
    for (let cx = 0; cx < 8; cx += 2) {
      let bits = 0
      for (let dx = 0; dx < 2; dx++) {
        for (let dy = 0; dy < 4; dy++) if (bitmap[top + dy]?.[cx + dx] === "#") bits |= DOT_BITS[dx]![dy]!
      }
      out += String.fromCodePoint(0x2800 + bits)
    }
    return out
  }
  return [line(0), line(4)]
}

const ART = Object.fromEntries(Object.entries(BITMAPS).map(([item, bitmap]) => [item, braille(bitmap)])) as Record<
  ActivityItem,
  [string, string]
>

export interface Icons {
  /** One-cell icons, as the status bar's branch takes. */
  glyph: Record<ActivityItem, string>
  /** The activity bar's icons drawn in dots; null draws `glyph` there. */
  art: Record<ActivityItem, [string, string]> | null
}

/** The icons for `VSTUI_ICONS`: `nerd` for one-cell codicons, `unicode`
 * for plain symbols; else icons drawn in dots, and codicons in the status bar. */
export function iconSet(env: string | undefined): Icons {
  if (env === "unicode") return { glyph: GLYPHS.unicode, art: null }
  if (env === "nerd") return { glyph: GLYPHS.nerd, art: null }
  return { glyph: GLYPHS.nerd, art: ART }
}

/** Rows per icon tile: a blank row, then the icon's two. */
const TILE = 3
/** Column of a one-cell icon in its tile. A space follows it, so terminals
 * that draw a Nerd Font icon two cells wide (Rio, Ghostty) have room for it. */
const ICON_COLUMN = 2

/** View tiles that fit above the settings tile. */
function viewTiles(height: number): number {
  return Math.max(0, Math.min(SIDEBAR_VIEWS.length, Math.floor(height / TILE) - 1))
}

/** The item at a row of a bar `height` rows tall. Views fill tiles from the
 * top, settings takes the bottom tile, and a view that does not fit is not there. */
export function activityItemAt(row: number, height: number): ActivityItem | null {
  if (row < 0 || row >= height || height < TILE * 2) return null
  if (row >= height - TILE) return "settings"
  const tile = Math.floor(row / TILE)
  return tile < viewTiles(height) ? SIDEBAR_VIEWS[tile]! : null
}

/** A count on an activity icon: nothing at 0, `99+` past 99. */
export function badgeText(n: number): string {
  return n <= 0 ? "" : n > 99 ? "99+" : String(n)
}

export class ActivityBar extends Renderable {
  /** The view the sidebar shows; null while the sidebar is hidden. */
  active: SidebarView | null = "explorer"
  /** Counts shown on view icons, such as source control's changes. */
  badges: Partial<Record<SidebarView, number>> = {}

  constructor(
    ctx: RenderContext,
    private readonly icons: Icons,
    onClick: (item: ActivityItem) => void,
  ) {
    super(ctx, { width: ACTIVITY_WIDTH, height: "100%" })
    this.onMouseDown = (e) => {
      const item = e.button === 0 ? activityItemAt(e.y - this.y, this.height) : null
      if (item) onClick(item)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    fill(buf, this.x, this.y, this.width, this.height, color(theme.panel))
    SIDEBAR_VIEWS.slice(0, viewTiles(this.height)).forEach((view, i) => {
      const top = this.y + i * TILE
      this.tile(buf, view, top, view === this.active)
      const badge = badgeText(this.badges[view] ?? 0)
      if (badge) buf.drawText(badge, this.x + ACTIVITY_WIDTH - width(badge), top + TILE - 1, color(theme.bright), color(theme.badge))
    })
    if (this.height >= TILE * 2) this.tile(buf, "settings", this.y + this.height - TILE, false)
  }

  /** One icon in a tile: bright with the accent bar when active, else dim. */
  private tile(buf: OptimizedBuffer, item: ActivityItem, top: number, active: boolean): void {
    const bg = color(theme.panel)
    const fg = color(active ? theme.bright : theme.dim)
    if (active) for (let r = 0; r < TILE; r++) buf.drawText("▌", this.x, top + r, color(theme.accent), bg)
    const art = this.icons.art?.[item]
    if (!art) {
      buf.drawText(`${this.icons.glyph[item]} `, this.x + ICON_COLUMN, top + Math.floor(TILE / 2), fg, bg)
      return
    }
    art.forEach((line, i) => buf.drawText(line, this.x + 1, top + 1 + i, fg, bg))
  }
}

/** A view that a later stage builds: its title and a line saying so. */
export class PlaceholderView extends Renderable {
  title = ""

  constructor(ctx: RenderContext) {
    super(ctx, { width: SIDEBAR_WIDTH, height: "100%", visible: false })
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, this.title, w - 1, color(theme.fg), bg, true)
    text(buf, this.x + 1, this.y + 2, "Coming in a later stage.", w - 1, color(theme.dim), bg)
  }
}

export class ExplorerView extends Renderable {
  tree: FileTree | null = null
  hasFocus = false
  /** Git changes by absolute NFC path, files and their folders. */
  decorations: Map<string, ChangeKind> = new Map()
  private scrollTop = 0
  /** The selection the scroll last followed. The wheel scrolls freely
   * until the selection changes. */
  private followed = -1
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
    if (tree.selected !== this.followed) {
      this.followed = tree.selected
      if (tree.selected < this.scrollTop) this.scrollTop = tree.selected
      if (tree.selected >= this.scrollTop + visible) this.scrollTop = tree.selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, rows.length - 1)))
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
      const kind = this.decorations.get(row.entry.path.normalize("NFC"))
      if (!kind) {
        text(buf, this.x, y, label, w, color(selected ? theme.bright : theme.fg), rowBg)
        continue
      }
      // A changed file: its kind's color and letter; a folder holding changes: a dot.
      const fg = color(changeColor(kind))
      text(buf, this.x, y, label, w - 3, fg, rowBg)
      buf.drawText(row.entry.isDir ? "•" : changeLetter(kind), this.x + w - 2, y, fg, rowBg)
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

/** Which status bar parts show, by their widths in cells. A message (0:
 * none) comes first: a question such as "Press Delete again to discard …"
 * must be read whole. The branch goes first, then the right items. */
export function statusParts(
  total: number,
  workspace: number,
  branch: number,
  message: number,
  right: number,
): { branch: boolean; right: boolean } {
  if (message === 0) return { branch: branch > 0, right: true }
  const fits = (b: boolean, r: boolean) => workspace + (b ? branch + 1 : 0) + message + 2 + (r ? right : 0) <= total
  if (branch > 0 && fits(true, true)) return { branch: true, right: true }
  return { branch: false, right: fits(false, true) }
}

export class StatusBar extends Renderable {
  workspace = ""
  /** The git branch with its icon; empty outside a repository. */
  branch = ""
  message: StatusMessage | null = null
  rightItems: string[] = []

  constructor(ctx: RenderContext) {
    super(ctx, { height: 1, width: "100%" })
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    fill(buf, this.x, this.y, this.width, 1, bg)
    const workspace = ` ${this.workspace} `
    const allRight = this.rightItems.map((s) => ` ${s} `).join("")
    const show = statusParts(this.width, width(workspace), width(this.branch), this.message ? width(this.message.text) : 0, width(allRight))
    const rightText = show.right ? allRight : ""
    const rightWidth = width(rightText)
    let x = this.x
    x += text(buf, x, this.y, workspace, this.width - rightWidth, color(theme.bright), color(theme.treeSelectedFocused))
    if (show.branch) x += 1 + text(buf, x + 1, this.y, this.branch, this.width - rightWidth - (x - this.x) - 2, color(theme.fg), bg)
    if (this.message) {
      const fg = color(this.message.error ? theme.error : theme.fg)
      text(buf, x + 1, this.y, this.message.text, this.width - rightWidth - (x - this.x) - 2, fg, bg)
    }
    if (rightWidth < this.width) buf.drawText(rightText, this.x + this.width - rightWidth, this.y, color(theme.fg), bg)
  }
}
