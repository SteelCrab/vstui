// The smaller parts of the screen: activity bar, explorer, tab bar, status bar.

import { ImageRenderable, Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { ChangeKind } from "@vstui/protocol"
import { loadIconImages, type IconImages } from "./activity-icons"
import type { FileTree } from "./file-tree"
import { fill, fit, text, width } from "./draw"
import { changeColor, changeLetter } from "./scm-view"
import { color, theme } from "./theme"

/** The accent bar, an icon image four cells wide, and a margin. */
export const ACTIVITY_WIDTH = 6
export const SIDEBAR_WIDTH = 28

/** Settings is a view too: the gear at the bottom of the activity bar shows it. */
export type SidebarView = "explorer" | "search" | "scm" | "debug" | "agents" | "remote" | "extensions" | "settings"
export type ActivityItem = SidebarView

/** The views in activity bar order, from the top; the gear is not one. */
export const SIDEBAR_VIEWS: SidebarView[] = ["explorer", "search", "scm", "debug", "agents", "remote", "extensions"]

export const VIEW_TITLES: Record<SidebarView, string> = {
  explorer: "EXPLORER",
  search: "SEARCH",
  scm: "SOURCE CONTROL",
  debug: "RUN AND DEBUG",
  agents: "AGENTS",
  remote: "REMOTE",
  extensions: "EXTENSIONS",
  settings: "SETTINGS",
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

/** The names of the views, as the More list shows them. */
export const VIEW_NAMES: Record<SidebarView, string> = {
  explorer: "Explorer",
  search: "Search",
  scm: "Source Control",
  debug: "Run and Debug",
  agents: "Agents",
  remote: "Remote Explorer",
  extensions: "Extensions",
  settings: "Settings",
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

/** An icon image in the bar, and its two colors. */
interface IconImage {
  view: ImageRenderable
  colors: IconImages
}

export class ActivityBar extends Renderable {
  /** The view the sidebar shows; null while the sidebar is hidden. */
  active: SidebarView | null = "explorer"
  /** Counts shown on view icons, such as source control's changes. */
  badges: Partial<Record<SidebarView, number>> = {}
  /** The icon images, or null when the icons are glyphs only or the image
   * files cannot be read. */
  private readonly images: Record<ActivityItem, IconImage> | null = null
  /** The theme colors the images have: they are tinted again for another theme. */
  private tinted = ""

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
    const items = Object.keys(icons.glyph) as ActivityItem[]
    const colors = icons.images ? loadIconImages(items, theme.activityBarInactiveFg, theme.activityBarFg) : null
    if (!colors) return
    // Each image keeps its place on the lower two rows of its tile, the
    // settings one at the bottom; one without a source draws nothing. Showing
    // and hiding by source, never by `visible`, keeps them laid out: a node
    // made visible would draw one frame before its layout.
    const images = {} as Record<ActivityItem, IconImage>
    for (const item of items) {
      const place = item === "settings" ? { bottom: 0 } : { top: SIDEBAR_VIEWS.indexOf(item) * TILE + TILE - IMAGE_HEIGHT }
      const view = new ImageRenderable(ctx, { position: "absolute", left: 1, width: IMAGE_WIDTH, height: IMAGE_HEIGHT, fit: "fit", ...place })
      this.add(view)
      images[item] = { view, colors: colors[item]! }
    }
    this.images = images
    this.tinted = `${theme.activityBarInactiveFg} ${theme.activityBarFg}`
  }

  /** Tints the images again when the theme changed their colors. */
  private retint(): void {
    const tint = `${theme.activityBarInactiveFg} ${theme.activityBarFg}`
    if (!this.images || tint === this.tinted) return
    this.tinted = tint
    const items = Object.keys(this.images) as ActivityItem[]
    const colors = loadIconImages(items, theme.activityBarInactiveFg, theme.activityBarFg)
    if (!colors) return
    for (const item of items) {
      const image = this.images[item]
      const old = image.colors
      // A shown image moves to its new source in renderSelf.
      image.colors = colors[item]!
      if (image.view.source === old.dim || image.view.source === old.bright) image.view.source = undefined
      old.dim.dispose()
      old.bright.dispose()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.retint()
    fill(buf, this.x, this.y, this.width, this.height, color(theme.activityBar))
    // A terminal without Kitty graphics or Sixel would get the images in
    // coarse blocks: it gets the glyphs.
    const asImages = this.images !== null && this.images.explorer.view.effectiveProtocol !== "blocks"
    for (const item of Object.keys(this.icons.glyph) as ActivityItem[]) {
      const top = tileTop(item, this.height)
      const active = item === this.active
      if (this.images) {
        const { view, colors } = this.images[item]
        const source = asImages && top !== null ? (active ? colors.bright : colors.dim) : undefined
        if (view.source !== source) view.source = source
      }
      if (top === null) continue
      this.tile(buf, item, this.y + top, active, !asImages)
      const badge = item === "settings" ? "" : badgeText(this.badges[item] ?? 0)
      if (badge) buf.drawText(badge, this.x + ACTIVITY_WIDTH - width(badge), this.y + top + TILE - 1, color(theme.badgeFg), color(theme.badge))
    }
    // More: active when the shown view is one of its views; its badge sums theirs.
    const hidden = hiddenViews(this.height)
    if (hidden.length === 0) return
    const top = this.y + viewTiles(this.height) * TILE
    const active = this.active !== null && hidden.includes(this.active)
    const bg = color(theme.activityBar)
    if (active) for (let r = 0; r < TILE; r++) buf.drawText("▌", this.x, top + r, color(theme.activityBarActiveBorder), bg)
    const fg = color(active ? theme.activityBarFg : theme.activityBarInactiveFg)
    buf.drawText(MORE_GLYPH, this.x + ICON_COLUMN, top + Math.floor(TILE / 2), fg, bg)
    const badge = badgeText(hidden.reduce((sum, view) => sum + (this.badges[view] ?? 0), 0))
    if (badge) buf.drawText(badge, this.x + ACTIVITY_WIDTH - width(badge), top + TILE - 1, color(theme.badgeFg), color(theme.badge))
  }

  /** One tile: the accent bar when active, and the icon glyph unless an
   * image shows it, bright when active, else dim. */
  private tile(buf: OptimizedBuffer, item: ActivityItem, top: number, active: boolean, glyph: boolean): void {
    const bg = color(theme.activityBar)
    if (active) for (let r = 0; r < TILE; r++) buf.drawText("▌", this.x, top + r, color(theme.activityBarActiveBorder), bg)
    if (!glyph) return
    const fg = color(active ? theme.activityBarFg : theme.activityBarInactiveFg)
    buf.drawText(`${this.icons.glyph[item]} `, this.x + ICON_COLUMN, top + Math.floor(TILE / 2), fg, bg)
  }

  protected override destroySelf(): void {
    for (const image of Object.values(this.images ?? {})) {
      image.colors.dim.dispose()
      image.colors.bright.dispose()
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
        text(buf, this.x, y, label, w, color(selected ? (this.hasFocus ? theme.listSelectionFg : theme.bright) : theme.fg), rowBg)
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
      if (active) buf.drawText("▎", this.x + x, this.y, color(theme.tabBorderTop), bg)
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

const RESTRICTED = " Restricted Mode "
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
    const restricted = this.restricted ? RESTRICTED : ""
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
