// The smaller parts of the screen: activity bar, explorer, tab bar, status bar.

import { ImageRenderable, Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { ChangeKind } from "@vstui/protocol"
import { bakeIconImages, canvasSize, loadIconMasks, type IconImages, type Mask } from "./activity-icons"
import { accentColor } from "./chat-appearance"
import { fileIcon } from "./file-icons"
import type { FileTree, TreeRow } from "./file-tree"
import { fill, fit, text, width } from "./draw"
import { t, upper } from "./l10n"
import { symbolIcon, symbolIconColor, type OutlineModel } from "./outline"
import { changeColor, changeLetter, hoverFill } from "./scm-view"
import { color, currentTheme, theme } from "./theme"

/** The accent bar, an icon image four cells wide, and a margin. */
export const ACTIVITY_WIDTH = 6
export const SIDEBAR_WIDTH = 28

/** Settings is a view too: the gear at the bottom of the activity bar shows it. */
export type SidebarView = "explorer" | "search" | "scm" | "debug" | "agents" | "remote" | "extensions" | "settings"
export type ActivityItem = SidebarView

/** The views in activity bar order, from the top; the gear is not one. */
export const SIDEBAR_VIEWS: SidebarView[] = ["explorer", "search", "scm", "debug", "agents", "remote", "extensions"]

/** A view's title, upper case as VS Code shows it, in the display language. */
export function viewTitle(view: SidebarView): string {
  return upper(view === "remote" ? t("Remote") : viewName(view))
}

/** VS Code's own icons (codicons) as a Nerd Font has them, and plain
 * symbols for terminals without a Nerd Font. A terminal draws such a glyph
 * in one cell, so it is small: where it can, the activity bar shows the
 * codicons as images instead. */
const GLYPHS: Record<"nerd" | "unicode", Record<ActivityItem, string>> = {
  nerd: {
    explorer: "\ueaf0",
    search: "\uea6d",
    scm: "\uea68",
    debug: "\ueb91",
    agents: "\ueb08",
    remote: "\ueb39",
    extensions: "\ueae6",
    settings: "\ueb51",
  },
  unicode: { explorer: "▤", search: "⌕", scm: "⑂", debug: "▷", agents: "✦", remote: "⇄", extensions: "⊞", settings: "⚙" },
}

export interface Icons {
  /** One-cell icons: the status bar's branch, and the activity bar where
   * the terminal draws no images. */
  glyph: Record<ActivityItem, string>
  /** Whether the activity bar shows icon images where the terminal can. */
  images: boolean
}

/** Whether the icons are a Nerd Font's codicons, not plain symbols. */
export function nerdIcons(icons: Icons): boolean {
  return icons.glyph !== GLYPHS.unicode
}

/** The icons for `VSTUI_ICONS`: `nerd` for one-cell codicons only,
 * `unicode` for plain symbols; else codicon images, and one-cell codicons
 * in the status bar and in terminals without images. */
export function iconSet(env: string | undefined): Icons {
  if (env === "unicode") return { glyph: GLYPHS.unicode, images: false }
  if (env === "nerd") return { glyph: GLYPHS.nerd, images: false }
  return { glyph: GLYPHS.nerd, images: true }
}

/** Rows per icon tile: a blank row, then the icon image's two. */
const TILE = 3
/** An icon image's size in cells. */
const IMAGE_WIDTH = 4
const IMAGE_HEIGHT = 2
/** Column of a one-cell icon in its tile. A space follows it, so terminals
 * that draw a Nerd Font icon two cells wide (Rio, Ghostty) have room for it. */
const ICON_COLUMN = 2
/** Row of a one-cell icon in its tile: the middle one. */
const GLYPH_ROW = Math.floor(TILE / 2)

/** A view's name, as the More list shows it, in the display language. */
export function viewName(view: SidebarView): string {
  switch (view) {
    case "explorer":
      return t("Explorer")
    case "search":
      return t("Search")
    case "scm":
      return t("Source Control")
    case "debug":
      return t("Run and Debug")
    case "agents":
      return t("Agents")
    case "remote":
      return t("Remote Explorer")
    case "extensions":
      return t("Extensions")
    case "settings":
      return t("Settings")
  }
}

/** What a tile of the bar is: a view, More (the views that do not fit),
 * or the gear. */
export type ActivityTile = ActivityItem | "more"

/** The glyph of More. */
const MORE_GLYPH = "…"

/** Tiles that fit above the settings tile. */
function slots(height: number): number {
  return Math.max(0, Math.floor(height / TILE) - 1)
}

/** View tiles shown above the settings tile: when not all fit, the last
 * slot is More, as in VS Code. */
function viewTiles(height: number): number {
  const n = slots(height)
  return n >= SIDEBAR_VIEWS.length ? SIDEBAR_VIEWS.length : Math.max(0, n - 1)
}

/** The views behind More in a bar `height` rows tall. */
export function hiddenViews(height: number): SidebarView[] {
  return slots(height) === 0 ? [] : SIDEBAR_VIEWS.slice(viewTiles(height))
}

/** The tile at a row of a bar `height` rows tall. Views fill tiles from the
 * top, More follows them when some do not fit, settings takes the bottom tile. */
export function activityItemAt(row: number, height: number): ActivityTile | null {
  if (row < 0 || row >= height || height < TILE * 2) return null
  if (row >= height - TILE) return "settings"
  const tile = Math.floor(row / TILE)
  if (tile < viewTiles(height)) return SIDEBAR_VIEWS[tile]!
  return tile === viewTiles(height) && hiddenViews(height).length > 0 ? "more" : null
}

/** A count on an activity icon: nothing at 0, `99+` past 99. */
export function badgeText(n: number): string {
  return n <= 0 ? "" : n > 99 ? "99+" : String(n)
}

/** Where an item's tile starts in a bar `height` rows tall, or null when it
 * does not fit (see `activityItemAt`). */
function tileTop(item: ActivityItem, height: number): number | null {
  if (item === "settings") return height >= TILE * 2 ? height - TILE : null
  const i = SIDEBAR_VIEWS.indexOf(item)
  return i < viewTiles(height) ? i * TILE : null
}

export class ActivityBar extends Renderable {
  /** The view the sidebar shows; null while the sidebar is hidden. */
  active: SidebarView | null = "explorer"
  /** Counts shown on view icons, such as source control's changes. */
  badges: Partial<Record<SidebarView, number>> = {}
  /** The tile under the mouse: its icon is bright, as in VS Code. */
  private hovered: ActivityTile | null = null
  /** Each icon's shape, or null when the icons are glyphs only or the
   * image files cannot be read. */
  private readonly masks: Record<ActivityItem, Mask> | null = null
  /** Where each icon image shows. */
  private readonly views: Record<ActivityItem, ImageRenderable> | null = null
  /** The icons baked for the theme and the cells' shape (see `bake`). */
  private baked: Record<ActivityItem, IconImages> | null = null
  /** What `baked` was baked for: the colors and the canvas size. */
  private bakedFor = ""

  constructor(
    ctx: RenderContext,
    private readonly icons: Icons,
    onClick: (item: ActivityTile) => void,
  ) {
    super(ctx, { width: ACTIVITY_WIDTH, height: "100%" })
    this.onMouseDown = (e) => {
      const item = e.button === 0 ? activityItemAt(e.y - this.y, this.height) : null
      if (item) onClick(item)
    }
    // Moving onto an image inside the bar sends the bar an out, then a move.
    this.onMouseMove = (e) => this.hover(activityItemAt(e.y - this.y, this.height))
    this.onMouseOut = () => this.hover(null)
    const items = Object.keys(icons.glyph) as ActivityItem[]
    const masks = icons.images ? loadIconMasks(items) : null
    if (!masks) return
    // Each image keeps its place on the lower two rows of its tile, the
    // settings one at the bottom; one without a source draws nothing. Showing
    // and hiding by source, never by `visible`, keeps them laid out: a node
    // made visible would draw one frame before its layout. `fill` stretches
    // the image over its whole cell box, so no cell under it keeps the
    // terminal's own background; its canvas has the box's shape, so the
    // icon is not distorted.
    const views = {} as Record<ActivityItem, ImageRenderable>
    for (const item of items) {
      const place = item === "settings" ? { bottom: 0 } : { top: SIDEBAR_VIEWS.indexOf(item) * TILE + TILE - IMAGE_HEIGHT }
      const view = new ImageRenderable(ctx, { position: "absolute", left: 1, width: IMAGE_WIDTH, height: IMAGE_HEIGHT, fit: "fill", ...place })
      this.add(view)
      views[item] = view
    }
    this.masks = masks as Record<ActivityItem, Mask>
    this.views = views
  }

  private hover(tile: ActivityTile | null): void {
    if (tile === this.hovered) return
    this.hovered = tile
    this.requestRender()
  }

  /** Bakes the icons again when the theme's colors or the cells' shape
   * changed. A shown image moves to its new source in renderSelf. */
  private bake(): void {
    if (!this.masks || !this.views) return
    const colors = { dim: theme.activityBarInactiveFg, bright: theme.activityBarFg, background: theme.activityBar }
    // The image's cell box in pixels, width over height. Cells are taken
    // as 1:2 until the terminal tells their size.
    const aspect = IMAGE_WIDTH / (IMAGE_HEIGHT * this.views.explorer.cellAspectRatio)
    // All icons are one size: the explorer's canvas stands for all.
    const canvas = canvasSize(this.masks.explorer, aspect)
    const key = `${colors.dim} ${colors.bright} ${colors.background} ${canvas.width}x${canvas.height}`
    if (key === this.bakedFor) return
    this.bakedFor = key
    const old = this.baked
    this.baked = bakeIconImages(this.masks, colors, aspect) as Record<ActivityItem, IconImages>
    // An image view keeps its own reference until its source changes.
    for (const images of Object.values(old ?? {})) {
      images.dim.dispose()
      images.bright.dispose()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.bake()
    fill(buf, this.x, this.y, this.width, this.height, color(theme.activityBar))
    // A terminal without Kitty graphics or Sixel would get the images in
    // coarse blocks: it gets the glyphs.
    const asImages = this.views !== null && this.views.explorer.effectiveProtocol !== "blocks"
    for (const item of Object.keys(this.icons.glyph) as ActivityItem[]) {
      const top = tileTop(item, this.height)
      const active = item === this.active
      const bright = active || item === this.hovered
      if (this.views && this.baked) {
        const view = this.views[item]
        const source = asImages && top !== null ? this.baked[item][bright ? "bright" : "dim"] : undefined
        if (view.source !== source) view.source = source
      }
      if (top === null) continue
      this.tile(buf, item, this.y + top, active, bright, !asImages)
      const badge = item === "settings" ? "" : badgeText(this.badges[item] ?? 0)
      if (badge) buf.drawText(badge, this.x + ACTIVITY_WIDTH - width(badge), this.y + top + TILE - 1, color(theme.badgeFg), color(theme.badge))
    }
    // More: active when the shown view is one of its views; its badge sums theirs.
    const hidden = hiddenViews(this.height)
    if (hidden.length === 0) return
    const top = this.y + viewTiles(this.height) * TILE
    const active = this.active !== null && hidden.includes(this.active)
    if (active) this.indicator(buf, top, TILE)
    const fg = color(active || this.hovered === "more" ? theme.activityBarFg : theme.activityBarInactiveFg)
    buf.drawText(MORE_GLYPH, this.x + ICON_COLUMN, top + GLYPH_ROW, fg, color(theme.activityBar))
    const badge = badgeText(hidden.reduce((sum, view) => sum + (this.badges[view] ?? 0), 0))
    if (badge) buf.drawText(badge, this.x + ACTIVITY_WIDTH - width(badge), top + TILE - 1, color(theme.badgeFg), color(theme.badge))
  }

  /** The active indicator on `rows` rows from `top`. VS Code's spans its
   * item, whose icon is centered: a glyph tile's whole height does, with the
   * glyph in its middle row; an image sits below its tile's blank row, so
   * there the indicator spans the image's rows. */
  private indicator(buf: OptimizedBuffer, top: number, rows: number): void {
    for (let r = 0; r < rows; r++) buf.drawText("▌", this.x, top + r, color(theme.activityBarActiveBorder), color(theme.activityBar))
  }

  /** One tile: the indicator when active, and the icon glyph unless an
   * image shows it, bright when active or under the mouse, else dim. */
  private tile(buf: OptimizedBuffer, item: ActivityItem, top: number, active: boolean, bright: boolean, glyph: boolean): void {
    if (active && glyph) this.indicator(buf, top, TILE)
    if (active && !glyph) this.indicator(buf, top + TILE - IMAGE_HEIGHT, IMAGE_HEIGHT)
    if (!glyph) return
    const fg = color(bright ? theme.activityBarFg : theme.activityBarInactiveFg)
    buf.drawText(`${this.icons.glyph[item]} `, this.x + ICON_COLUMN, top + GLYPH_ROW, fg, color(theme.activityBar))
  }

  protected override destroySelf(): void {
    for (const images of Object.values(this.baked ?? {})) {
      images.dim.dispose()
      images.bright.dispose()
    }
    super.destroySelf()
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
    text(buf, this.x + 1, this.y + 2, t("Coming in a later stage."), w - 1, color(theme.dim), bg)
  }
}

/** What the Explorer's parts do with a click: the files' rows and the
 * Outline view's header, menu button and rows, and Collapse All. */
export type ExplorerEvents = {
  outlineHeader: () => void
  outlineMenu: () => void
  outlineRow: (index: number) => void
  collapseAll: () => void
}

/** The colors one row of the Files panel draws with. */
type RowStyle = { bg: RGBA; fg: string; dim: string; line: string; selection: RGBA; light: boolean }

/**
 * The indent guide to highlight, as VS Code does: the one beside the
 * selected row and its siblings, or beside the children of a selected open
 * folder. `owner`: the index of the folder the guide belongs to; `level`:
 * that folder's depth. No guide for a top-level row.
 */
export function activeGuide(rows: TreeRow[], selected: number): { level: number; owner: number } {
  const row = rows[selected]
  if (!row) return { level: -1, owner: -1 }
  if (row.expanded) return { level: row.depth, owner: selected }
  for (let i = selected - 1; i >= 0; i--) {
    if (rows[i]!.depth < row.depth) return { level: row.depth - 1, owner: i }
  }
  return { level: -1, owner: -1 }
}

/** The Collapse All button: a codicon in a Nerd Font, else a plain symbol. */
const COLLAPSE_ALL = { nerd: "\ueac5", unicode: "⊟" }

/** The Explorer: its folder's files, and under them the Outline view.
 *
 * Beside the chat (`workspace`) it is the Files panel instead: the Git
 * panel's colors and spacing, an icon for each kind of file, indent guides,
 * and no Outline, as the chat has no editor to outline. */
export class ExplorerView extends Renderable {
  closeBrowser?: () => void
  /** Beside the chat, not in the editor's sidebar. */
  workspace = false
  /** The chat's accent color name, for the selected row's bar. */
  accent?: string
  tree: FileTree | null = null
  hasFocus = false
  /** Git changes by absolute NFC path, files and their folders. */
  decorations: Map<string, ChangeKind> = new Map()
  /** The Outline view, and whether it is expanded and has the focus. */
  outline: OutlineModel | null = null
  outlineOpen = false
  outlineFocus = false
  /** What the outline says when it has no symbols to show. */
  outlineMessage = ""
  /** Symbol icons from a Nerd Font, else letters. */
  nerd = true
  private scrollTop = 0
  /** The selection the scroll last followed. The wheel scrolls freely
   * until the selection changes. */
  private followed = -1
  private outlineTop = 0
  private outlineFollowed = -1
  /** The cell under the pointer, view-relative; -1 for none. Beside the chat only. */
  private hover = { x: -1, y: -1 }
  /** Rows above the tree: title and workspace name. */
  private static readonly HEADER = 2

  constructor(ctx: RenderContext, onRow: (index: number) => void, events?: ExplorerEvents) {
    super(ctx, { width: SIDEBAR_WIDTH, height: "100%" })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      if (this.workspace) return this.workspaceClick(e.x - this.x, e.y - this.y, onRow, events)
      const parts = this.parts()
      const y = e.y - this.y
      if (this.closeBrowser && y === 0 && e.x - this.x >= this.width - 4) return this.closeBrowser()
      if (y === parts.outlineY) {
        if (this.outlineOpen && e.x - this.x === this.width - 3) return events?.outlineMenu()
        return events?.outlineHeader()
      }
      if (y > parts.outlineY) return events?.outlineRow(y - parts.outlineY - 1 + this.outlineTop)
      const row = y - ExplorerView.HEADER
      if (row >= 0) onRow(row + this.scrollTop)
    }
    this.onMouseMove = (e) => {
      if (!this.workspace) return
      const x = e.x - this.x
      const inside = x >= this.inset && x < this.width - this.inset
      this.pointAt(inside ? x : -1, inside ? e.y - this.y : -1)
    }
    this.onMouseOut = () => this.pointAt(-1, -1)
    this.onMouseScroll = (e) => {
      const step = e.scroll?.direction === "up" ? -3 : 3
      if (this.workspace) {
        const hidden = (this.tree?.rows().length ?? 0) - this.listRows()
        this.scrollTop = Math.max(0, Math.min(hidden, this.scrollTop + step))
      } else if (e.y - this.y > this.parts().outlineY) {
        const rows = this.outline?.rows().length ?? 0
        this.outlineTop = Math.max(0, Math.min(Math.max(0, rows - 1), this.outlineTop + step))
      } else {
        const rows = this.tree?.rows().length ?? 0
        this.scrollTop = Math.max(0, Math.min(Math.max(0, rows - 1), this.scrollTop + step))
      }
      this.requestRender()
    }
  }

  /** Rows of the files, and the row of the Outline view's header: at the
   * bottom when collapsed, else half way down, as VS Code splits them. */
  parts(): { treeRows: number; outlineY: number } {
    const below = this.height - ExplorerView.HEADER
    const outline = this.outlineOpen ? Math.max(2, Math.floor(below / 2)) : 1
    return { treeRows: Math.max(0, below - outline), outlineY: this.height - outline }
  }

  /** Rows the outline's list shows. */
  outlineRows(): number {
    return Math.max(0, this.height - this.parts().outlineY - 1)
  }

  // --- Beside the chat: the Files panel ---

  private pointAt(x: number, y: number): void {
    if (x === this.hover.x && y === this.hover.y) return
    this.hover = { x, y }
    this.requestRender()
  }

  /** The side margins, as the Git panel has them. */
  private get inset(): number {
    return this.width < 32 ? 1 : this.width < 60 ? 2 : 4
  }

  /** Tall enough for a blank row above the title and a line under it. */
  private get docked(): boolean {
    return this.height >= 12
  }

  private get titleRow(): number {
    return this.docked ? 1 : 0
  }

  private get listTop(): number {
    return this.docked ? 4 : 1
  }

  /** Rows the files' list shows; a blank row stays at the bottom when docked. */
  private listRows(): number {
    return Math.max(0, this.height - this.listTop - (this.docked ? 1 : 0))
  }

  /** Columns of the title's buttons: close at the right margin, Collapse All before it. */
  private get closeX(): number {
    return this.width - this.inset - 2
  }

  private get collapseX(): number {
    return this.closeX - 3
  }

  private workspaceClick(x: number, y: number, onRow: (index: number) => void, events?: ExplorerEvents): void {
    if (x < this.inset || x >= this.width - this.inset) return
    if (y === this.titleRow) {
      if (this.closeBrowser && Math.abs(x - this.closeX) <= 1) return this.closeBrowser()
      if (Math.abs(x - this.collapseX) <= 1) events?.collapseAll()
      return
    }
    const row = y - this.listTop
    const index = row + this.scrollTop
    if (row >= 0 && row < this.listRows() && index < (this.tree?.rows().length ?? 0)) onRow(index)
  }

  private drawWorkspace(buf: OptimizedBuffer): void {
    const palette = currentTheme().workspace
    const bg = color(palette["git.background"] ?? theme.panel)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const left = this.inset
    const span = this.width - left * 2
    if (span < 8) return
    const fg = palette["git.foreground"] ?? theme.fg
    const dim = palette["git.branch"] ?? theme.dim
    const line = palette["git.border"] ?? palette.border ?? theme.border
    const tree = this.tree
    const titleY = this.y + this.titleRow
    const buttons = this.width - this.collapseX + 1
    text(buf, this.x + left + 1, titleY, t("Files"), span - buttons - 1, color(palette["git.header"] ?? theme.bright), bg, true)
    const collapse = this.nerd ? COLLAPSE_ALL.nerd : COLLAPSE_ALL.unicode
    const canCollapse = !!tree?.canCollapse()
    this.drawButton(buf, this.collapseX, collapse, canCollapse ? fg : line, bg, canCollapse)
    if (this.closeBrowser) this.drawButton(buf, this.closeX, "×", fg, bg, true)
    if (this.docked) text(buf, this.x + left, titleY + 1, "─".repeat(span), span, color(line), bg)
    if (!tree) return
    const rows = tree.rows()
    const visible = this.listRows()
    if (rows.length === 0) {
      if (!tree.loaded) return
      const notice = t("This folder is empty.")
      const x = Math.max(left, Math.floor((this.width - width(notice)) / 2))
      text(buf, this.x + x, this.y + this.listTop, notice, span, color(dim), bg)
      return
    }
    if (tree.selected !== this.followed) {
      this.followed = tree.selected
      if (tree.selected < this.scrollTop) this.scrollTop = tree.selected
      if (tree.selected >= this.scrollTop + visible) this.scrollTop = tree.selected - visible + 1
    }
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, rows.length - visible))
    const guide = activeGuide(rows, tree.selected)
    const selection = color(palette["git.selectionBackground"] ?? (this.hasFocus ? theme.treeSelectedFocused : theme.treeSelected))
    const style: RowStyle = { bg, fg, dim, line, selection, light: currentTheme().type === "light" }
    // ancestors[d]: the index of the row's folder at depth d, for its guides.
    const ancestors: number[] = []
    for (let index = 0; index < Math.min(rows.length, this.scrollTop + visible); index++) {
      const row = rows[index]!
      ancestors.length = row.depth
      ancestors.push(index)
      if (index < this.scrollTop) continue
      const guides = ancestors.slice(0, row.depth).map((owner, level) => level === guide.level && owner === guide.owner)
      this.drawWorkspaceRow(buf, row, this.listTop + index - this.scrollTop, index === tree.selected, guides, style)
    }
    if (rows.length > visible) {
      const size = Math.max(1, Math.round((visible * visible) / rows.length))
      const top = Math.round((this.scrollTop * (visible - size)) / (rows.length - visible))
      for (let i = 0; i < size; i++) buf.drawText("▕", this.x + this.width - 1, this.y + this.listTop + top + i, color(dim), bg)
    }
  }

  /** A title button: its cell, and under the pointer a hover fill around it. */
  private drawButton(buf: OptimizedBuffer, x: number, glyph: string, ink: string, bg: RGBA, active: boolean): void {
    const hovered = active && this.hover.y === this.titleRow && Math.abs(this.hover.x - x) <= 1
    const fillBg = hovered ? hoverFill(bg, color(ink)) : bg
    if (hovered) fill(buf, this.x + x - 1, this.y + this.titleRow, 3, 1, fillBg)
    buf.drawText(glyph, this.x + x, this.y + this.titleRow, color(ink), fillBg)
  }

  /** One file or folder: guides, the folder's arrow, the icon, the name and
   * its Git letter; `row` is view-relative. */
  private drawWorkspaceRow(buf: OptimizedBuffer, entry: TreeRow, row: number, selected: boolean, guides: boolean[], style: RowStyle): void {
    const palette = currentTheme().workspace
    const left = this.inset
    const y = this.y + row
    const hovered = this.hover.y === row
    const bg = selected ? style.selection : hovered ? hoverFill(style.bg, color(style.fg)) : style.bg
    fill(buf, this.x + left, y, this.width - left * 2, 1, bg)
    if (selected && this.hasFocus) {
      buf.drawText("▎", this.x + left, y, color(accentColor(this.accent ?? currentTheme().appearance.accent ?? palette.accent ?? "coral")), bg)
    }
    const tailX = this.width - left - 2
    let x = left + 1
    for (const active of guides) {
      if (x >= tailX) return
      buf.drawText("│", this.x + x, y, color(active ? style.dim : style.line), bg)
      x += 2
    }
    if (x + 2 >= tailX) return
    if (entry.entry.isDir) buf.drawText(entry.expanded ? "▾" : "▸", this.x + x, y, color(style.dim), bg)
    x += 2
    if (this.nerd && x + 2 < tailX) {
      const icon = fileIcon(entry.entry.name, entry.entry.isDir, entry.expanded, style.light)
      buf.drawText(icon.glyph, this.x + x, y, color(icon.color), bg)
      x += 2
    }
    const kind = this.decorations.get(entry.entry.path.normalize("NFC"))
    const selectedInk = selected ? palette["git.selectionForeground"] : undefined
    const ink = selectedInk ?? (kind ? changeColor(kind) : style.fg)
    text(buf, this.x + x, y, entry.entry.name, tailX - 1 - x, color(ink), bg)
    // A changed file: its kind's letter; a folder holding changes: a dot.
    if (kind) buf.drawText(entry.entry.isDir ? "•" : changeLetter(kind), this.x + tailX, y, color(changeColor(kind)), bg, 1)
  }

  // --- In the editor's sidebar ---

  protected override renderSelf(buf: OptimizedBuffer): void {
    if (this.workspace) return this.drawWorkspace(buf)
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, viewTitle("explorer"), this.closeBrowser ? w - 4 : w - 1, color(theme.fg), bg, true)
    if (this.closeBrowser && w >= 4) text(buf, this.x + w - 2, this.y, "×", 1, color(theme.fg), bg, true)
    this.drawOutline(buf, bg, w)
    const tree = this.tree
    if (!tree) return
    const name = tree.root.split("/").filter(Boolean).pop() ?? tree.root
    text(buf, this.x + 1, this.y + 1, `▾ ${name.toUpperCase()}`, w - 1, color(theme.fg), bg, true)

    const rows = tree.rows()
    const visible = this.parts().treeRows
    const treeFocus = this.hasFocus && !this.outlineFocus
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
      const rowBg = selected ? color(treeFocus ? theme.treeSelectedFocused : theme.treeSelected) : bg
      fill(buf, this.x, y, w, 1, rowBg)
      const marker = row.entry.isDir ? (row.expanded ? "▾ " : "▸ ") : "  "
      const label = `${"  ".repeat(row.depth + 1)}${marker}${row.entry.name}`
      const kind = this.decorations.get(row.entry.path.normalize("NFC"))
      if (!kind) {
        text(buf, this.x, y, label, w, color(selected ? (treeFocus ? theme.listSelectionFg : theme.bright) : theme.fg), rowBg)
        continue
      }
      // A changed file: its kind's color and letter; a folder holding changes: a dot.
      const fg = color(changeColor(kind))
      text(buf, this.x, y, label, w - 3, fg, rowBg)
      buf.drawText(row.entry.isDir ? "•" : changeLetter(kind), this.x + w - 2, y, fg, rowBg)
    }
  }

  /** The Outline view: its header, then its symbols or why it has none. */
  private drawOutline(buf: OptimizedBuffer, bg: ReturnType<typeof color>, w: number): void {
    const { outlineY } = this.parts()
    const y0 = this.y + outlineY
    const model = this.outline
    fill(buf, this.x, y0, w, 1, bg)
    text(buf, this.x + 1, y0, `${this.outlineOpen ? "▾" : "▸"} ${upper(t("Outline"))}`, w - 1, color(theme.fg), bg, true)
    if (!this.outlineOpen || !model) return
    // The type filter, then the button of the view's other actions.
    buf.drawText("⋯", this.x + w - 2, y0, color(theme.fg), bg)
    if (model.filter) {
      const shown = fit(model.filter, Math.max(1, Math.floor(w / 2) - 2))
      const x = this.x + w - 4 - width(shown)
      buf.drawText(shown, x, y0, color(theme.fg), color(theme.input))
    }
    const rows = model.rows()
    const visible = this.outlineRows()
    if (rows.length === 0) {
      const message = model.filter ? t("No results found.") : this.outlineMessage
      text(buf, this.x + 2, y0 + 1, message, w - 3, color(theme.dim), bg)
      return
    }
    if (model.selected !== this.outlineFollowed) {
      this.outlineFollowed = model.selected
      if (model.selected < this.outlineTop) this.outlineTop = model.selected
      if (model.selected >= this.outlineTop + visible) this.outlineTop = model.selected - visible + 1
    }
    this.outlineTop = Math.max(0, Math.min(this.outlineTop, Math.max(0, rows.length - visible)))
    const focused = this.hasFocus && this.outlineFocus
    for (let i = 0; i < visible; i++) {
      const index = this.outlineTop + i
      const row = rows[index]
      if (!row) break
      const y = y0 + 1 + i
      const selected = index === model.selected
      const rowBg = selected ? color(focused ? theme.treeSelectedFocused : theme.treeSelected) : bg
      fill(buf, this.x, y, w, 1, rowBg)
      const fg = color(selected ? (focused ? theme.listSelectionFg : theme.bright) : theme.fg)
      const marker = row.expandable ? (row.expanded ? "▾ " : "▸ ") : "  "
      const lead = `${"  ".repeat(row.depth)} ${marker}`
      let x = this.x + text(buf, this.x, y, lead, w, fg, rowBg)
      const icon = symbolIcon(row.node.item.kind, this.nerd)
      if (x + 2 <= this.x + w) {
        buf.drawText(icon, x, y, color(symbolIconColor(row.node.item.kind)), rowBg)
        x += 2
      }
      const room = this.x + w - x
      const name = fit(row.node.item.name, room)
      text(buf, x, y, name, room, fg, rowBg)
      // The chars the filter matched, in the highlight color.
      if (row.matches.length > 0) {
        const chars = [...name]
        let cx = x
        chars.forEach((ch, i) => {
          if (row.matches.includes(i) && cx + width(ch) <= this.x + w) buf.drawText(ch, cx, y, color(theme.accent), rowBg)
          cx += width(ch)
        })
      }
      const detail = row.node.item.detail
      const used = width(name)
      if (detail && used + 2 < room) text(buf, x + used + 1, y, detail, room - used - 1, color(theme.dim), rowBg)
    }
  }
}

export type Tab = { title: string; dirty: boolean }

export class TabBar extends Renderable {
  tabs: Tab[] = []
  activeIndex = -1
  /** Its editor group has the focus: the active tab shows the accent mark. */
  groupFocused = true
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
    fill(buf, this.x, this.y, this.width, 1, color(theme.tabsBg))
    this.hits = []
    let x = 0
    this.tabs.forEach((tab, i) => {
      const active = i === this.activeIndex
      const bg = color(active ? theme.tabActiveBg : theme.tabInactiveBg)
      const label = ` ${fit(tab.title, 24)} `
      const w = 1 + width(label) + 2
      if (x + w > this.width) return
      fill(buf, this.x + x, this.y, w, 1, bg)
      if (active && this.groupFocused) buf.drawText("▎", this.x + x, this.y, color(theme.tabBorderTop), bg)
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

const PROBLEMS = Symbol("problems")
const TRUST = Symbol("trust")

/** An item an extension put in the status bar; a click runs `id`'s command. */
export type StatusItem = { id: string | null; text: string }

export class StatusBar extends Renderable {
  /** The remote indicator at the left: `SSH: <host>` in a remote window,
   * the remote icon in a local one. */
  remote = ""
  /** The window is connected to a remote host: the indicator is on the accent color. */
  remoteActive = false
  workspace = ""
  /** The git branch with its icon; empty outside a repository. */
  branch = ""
  /** Problem counts, such as `⊗ 2 ⚠ 1`; a click shows the problems. */
  problems = ""
  message: StatusMessage | null = null
  /** A dim note before the right items, such as a missing language server. */
  hint = ""
  /** The folder is not trusted: "Restricted Mode" shows; a click asks. */
  restricted = false
  /** The name of the session being debugged: the bar takes the debugging
   * color and shows it; empty when not debugging. */
  debugging = ""
  rightItems: string[] = []
  /** Extension items after the branch, and before the right items. */
  extensionLeft: StatusItem[] = []
  extensionRight: StatusItem[] = []
  /** Where each clickable item was drawn: an extension's command id, or
   * one of the built-in items. */
  private hits: { start: number; end: number; id: string | typeof PROBLEMS | typeof TRUST }[] = []

  constructor(
    ctx: RenderContext,
    events: { click?: (id: string) => void; remote?: () => void; problems?: () => void; trust?: () => void } = {},
  ) {
    super(ctx, { height: 1, width: "100%" })
    this.onMouseDown = (e) => {
      const x = e.x - this.x
      if (e.button === 0 && this.remote && x < width(` ${this.remote} `)) return events.remote?.()
      const hit = this.hits.find((h) => h.start <= x && x < h.end)
      if (hit?.id === PROBLEMS) events.problems?.()
      else if (hit?.id === TRUST) events.trust?.()
      else if (hit) events.click?.(hit.id)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    // VS Code's status bar takes the debugging colors while a session runs.
    const [bgHex, fgHex] = this.debugging ? [theme.statusBarDebugging, theme.statusBarDebuggingFg] : [theme.statusBar, theme.statusBarFg]
    const bg = color(bgHex)
    const fgColor = color(fgHex)
    fill(buf, this.x, this.y, this.width, 1, bg)
    this.hits = []
    const remote = this.remote ? ` ${this.remote} ` : ""
    const restricted = this.restricted ? ` ${t("Restricted Mode")} ` : ""
    const workspace = ` ${this.workspace} `
    const debug = this.debugging ? ` ▷ ${this.debugging} ` : ""
    const extLeft = debug + this.extensionLeft.map((i) => ` ${i.text} `).join("")
    const extRight = this.extensionRight.map((i) => ` ${i.text} `).join("")
    const hint = this.hint ? ` ${this.hint} ` : ""
    const allRight = hint + extRight + this.rightItems.map((s) => ` ${s} `).join("")
    const branch = [this.branch, this.problems].filter((s) => s).join("  ") + extLeft
    const left = width(remote) + width(restricted) + width(workspace)
    const show = statusParts(this.width, left, width(branch), this.message ? width(this.message.text) : 0, width(allRight))
    const rightText = show.right ? allRight : ""
    const rightWidth = width(rightText)
    let x = this.x
    if (remote) {
      const [fg, back] = this.remoteActive ? [theme.remoteFg, theme.remoteBg] : [fgHex, bgHex]
      x += text(buf, x, this.y, remote, this.width - rightWidth, color(fg), color(back), this.remoteActive)
    }
    if (restricted) {
      const start = x - this.x
      x += text(buf, x, this.y, restricted, this.width - rightWidth - start, color(theme.statusBarWarningFg), color(theme.statusBarWarningBg))
      this.hits.push({ start, end: x - this.x, id: TRUST })
    }
    x += text(buf, x, this.y, workspace, this.width - rightWidth - (x - this.x), color(theme.listSelectionFg), color(theme.treeSelectedFocused))
    if (show.branch) {
      const room = () => this.width - rightWidth - (x - this.x) - 1
      if (this.branch) x += 1 + text(buf, x + 1, this.y, this.branch, room() - 1, fgColor, bg)
      if (this.problems) {
        const start = x + (this.branch ? 2 : 1)
        const used = text(buf, start, this.y, this.problems, this.width - rightWidth - (start - this.x) - 1, fgColor, bg)
        this.hits.push({ start: start - this.x, end: start - this.x + used, id: PROBLEMS })
        x = start + used
      }
      if (debug) x += text(buf, x, this.y, debug, room(), fgColor, bg)
      for (const item of this.extensionLeft) {
        const start = x - this.x
        x += text(buf, x, this.y, ` ${item.text} `, room(), fgColor, bg)
        if (item.id) this.hits.push({ start, end: x - this.x, id: item.id })
      }
    }
    if (this.message) {
      const room = this.width - rightWidth - (x - this.x) - 2
      // An error is on VS Code's error item colors, a space on each side.
      if (this.message.error) text(buf, x, this.y, ` ${this.message.text} `, room + 1, color(theme.statusBarErrorFg), color(theme.statusBarErrorBg))
      else text(buf, x + 1, this.y, this.message.text, room, fgColor, bg)
    }
    if (rightWidth >= this.width || !show.right) return
    let rx = this.width - rightWidth
    buf.drawText(rightText, this.x + rx, this.y, fgColor, bg)
    rx += width(hint)
    for (const item of this.extensionRight) {
      const w = width(` ${item.text} `)
      if (item.id) this.hits.push({ start: rx, end: rx + w, id: item.id })
      rx += w
    }
  }
}
