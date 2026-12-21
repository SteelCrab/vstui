import type { ChatProject } from "./chat-thumbnails"
import { BoxRenderable, Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { ChatWorkspace, type Chat, type Conversations, type WorkspaceAction } from "./agent-workspace"
import type { Appearance } from "./chat-appearance"
import { TerminalPane } from "./terminal-pane"
import type { TerminalUi } from "./terminal-ui"
import type { Icons } from "./panels"
import { fill, text } from "./draw"
import { terminalMark } from "./picker-card"
import { fitGraphicText, font, roundedBox, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"
import { workspaceSymbol } from "./workspace-symbols"
import { dragSplit, dropTab, paneDrop, paneNeighbor, placeSplits, type Pane, type SplitDirection, type SplitTree } from "./split-tree"
import { color, currentTheme, theme } from "./theme"
import { usageGlyphs, usageIcon, usageInk, usageLogo } from "./usage-icons"

function place(view: Renderable, rect: { x: number; y: number; width: number; height: number }): void {
  view.visible = true
  view.left = rect.x
  view.top = rect.y
  view.width = rect.width
  view.height = rect.height
}

type Drag = (x: number, y: number, commit: boolean) => void

class SplitDivider extends Renderable {
  resize?: Drag
  private dragging?: Drag
  private hover = false

  constructor(ctx: RenderContext) {
    super(ctx, { position: "absolute" })
    this.onMouseOver = () => this.highlight(true)
    this.onMouseOut = () => this.highlight(false)
    this.onMouseDown = event => {
      event.stopPropagation()
      if (event.button !== 0) return
      // Capture the original bounds even while the live preview moves the divider.
      this.dragging = this.resize
      this.highlight(true)
    }
    this.onMouseDrag = event => {
      event.stopPropagation()
      this.dragging?.(event.x, event.y, false)
    }
    this.onMouseDragEnd = event => {
      event.stopPropagation()
      this.dragging?.(event.x, event.y, true)
      this.dragging = undefined
      this.highlight(false)
    }
    this.onMouseUp = event => {
      event.stopPropagation()
      this.dragging = undefined
      this.highlight(false)
    }
  }

  private highlight(hover: boolean): void {
    this.hover = hover
    this._ctx.setMousePointer(hover || this.dragging ? (this.width === 1 ? "col-resize" : "row-resize") : "auto")
    this.requestRender()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const palette = currentTheme().workspace
    const ink = color(this.hover || this.dragging ? palette.accent ?? theme.accent : palette.border ?? theme.border)
    const bg = color(palette["chat.background"] ?? theme.bg)
    if (this.height === 1) buf.drawText("─".repeat(this.width), this.x, this.y, ink, bg)
    else for (let row = 0; row < this.height; row++) buf.drawText("│", this.x, this.y + row, ink, bg)
  }
}

type HeaderPart = "title" | "menu" | "close"
type HeaderEvents = {
  focus(chat: Chat): void
  menu(chat: Chat, x: number, y: number): void
  close(chat: Chat): void
  drag(chat: Chat, x: number, y: number, commit: boolean): void
  title(chat: Chat): string
}

/** The title row of a split pane: drag it to move the pane, right click or
 * "⋯" for the pane menu, "×" to close it. It shows which pane has focus. */
class PaneHeader extends Renderable {
  chat?: Chat
  active = false
  /** A menu over the row: terminal pictures would hide it. */
  popup?: { left: number; top: number; width: number; height: number }
  private hover?: HeaderPart
  private pressed?: Chat
  private readonly graphic: WorkspaceGraphic

  constructor(ctx: RenderContext, events: HeaderEvents, images: boolean) {
    super(ctx, { position: "absolute", height: 1 })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const part = (x: number): HeaderPart => {
      const offset = x - this.x
      return offset >= this.width - 3 ? "close" : offset >= this.width - 6 ? "menu" : "title"
    }
    this.onMouseDown = e => {
      e.stopPropagation()
      const chat = this.chat
      this.pressed = undefined
      if (!chat) return
      if (e.button === 2) return events.menu(chat, e.x, e.y)
      if (e.button !== 0) return
      const at = part(e.x)
      if (at === "menu") return events.menu(chat, this.x + this.width - 6, this.y + this.height - 1)
      if (at === "close") return events.close(chat)
      this.pressed = chat
    }
    this.onMouseDrag = e => {
      e.stopPropagation()
      if (!this.pressed) return
      this._ctx.setMousePointer("grabbing")
      events.drag(this.pressed, e.x, e.y, false)
    }
    this.onMouseDragEnd = e => {
      e.stopPropagation()
      const chat = this.pressed
      this.pressed = undefined
      if (!chat) return
      this._ctx.setMousePointer("auto")
      events.drag(chat, e.x, e.y, true)
    }
    this.onMouseUp = e => {
      e.stopPropagation()
      const chat = this.pressed
      this.pressed = undefined
      if (chat && e.button === 0 && part(e.x) === "title") events.focus(chat)
    }
    this.onMouseMove = e => {
      const at = part(e.x)
      if (at === this.hover) return
      this.hover = at
      this._ctx.setMousePointer(at === "title" ? "grab" : "pointer")
      this.requestRender()
    }
    this.onMouseOut = () => {
      this.hover = undefined
      if (!this.pressed) this._ctx.setMousePointer("auto")
      this.requestRender()
    }
    this.title = events.title
  }

  private readonly title: (chat: Chat) => string

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  private covered(): boolean {
    const p = this.popup
    return !!p && this.x < p.left + p.width && p.left < this.x + this.width && this.y < p.top + p.height && p.top < this.y + this.height
  }

  /** Painted like the tab bar: the focused pane's row uses the active tab's
   * surface, the others the chat background, with the same hover colors. */
  protected override renderSelf(buf: OptimizedBuffer): void {
    const chat = this.chat
    const palette = currentTheme().workspace
    const accent = palette.accent ?? theme.accent
    const background = palette["chat.background"] ?? theme.bg
    const selected = palette["chat.userBackground"] ?? theme.treeSelected
    const hovered = palette["sidebar.hoverBackground"] ?? theme.panel
    const surface = this.active ? selected : this.hover === "title" ? hovered : background
    fill(buf, this.x, this.y, this.width, this.height, color(background))
    if (!chat || this.width < 8) return void this.graphic.hide()
    const ink = this.active ? palette["chat.userForeground"] ?? theme.bright
      : this.hover === "title" ? palette["sidebar.hoverIcon"] ?? theme.bright : palette["header.branch"] ?? theme.dim
    const quiet = this.active ? ink : palette["header.branch"] ?? theme.dim
    const light = currentTheme().type === "light"
    const provider = chat.terminal ? undefined : usageIcon(chat.providerId)
    const tint = provider ? usageInk(provider, ink, light) : ink
    const title = this.title(chat)
    const menuInk = this.hover === "menu" ? accent : quiet
    const closeInk = this.hover === "close" ? theme.error : quiet
    const key = JSON.stringify([title, chat.terminal ? "terminal" : provider ?? "custom", this.active, this.hover, surface, ink, tint, palette.glass])
    if (!this.covered() && this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      const tall = h >= 36
      const cy = h / 2
      if (surface !== background) surfaceBox(ctx, 3, 2, w - 6, h - 4, tall ? 12 : 7, surface, palette.glass)
      const size = tall ? 18 : 13
      let left = 12
      if (chat.terminal) terminalMark(ctx, left + size / 2, cy, tint, size + 4)
      else if (provider) usageLogo(ctx, provider, left + size / 2, cy, tint, size)
      else {
        ctx.save()
        ctx.translate(left + size / 2, cy)
        ctx.scale(size / 34, size / 34)
        settingsIcon(ctx, "provider", 0, 0, tint)
        ctx.restore()
      }
      left += size + 8
      const menu = (this.width - 4.5) * 9
      const close = (this.width - 1.5) * 9
      ctx.font = font(tall ? 16 : 13, this.active ? 650 : 500)
      ctx.fillStyle = ink
      ctx.fillText(fitGraphicText(ctx, title, menu - 16 - left), left, cy)
      for (const [part, x] of [["menu", menu], ["close", close]] as const) {
        if (this.hover === part) roundedBox(ctx, x - 12, cy - Math.min(12, h / 2 - 2), 24, Math.min(24, h - 4), 7, hovered)
      }
      ctx.save()
      ctx.translate(menu, cy)
      ctx.scale(tall ? 0.8 : 0.6, tall ? 0.8 : 0.6)
      workspaceSymbol(ctx, "menu", 0, 0, menuInk)
      ctx.restore()
      const arm = tall ? 5 : 4
      ctx.strokeStyle = closeInk
      ctx.lineWidth = 2
      ctx.lineCap = "round"
      ctx.beginPath()
      ctx.moveTo(close - arm, cy - arm)
      ctx.lineTo(close + arm, cy + arm)
      ctx.moveTo(close + arm, cy - arm)
      ctx.lineTo(close - arm, cy + arm)
      ctx.stroke()
    }, background)) return
    // Without terminal pictures: the same row in text cells.
    const bg = color(surface)
    const y = this.y + Math.floor(this.height / 2)
    fill(buf, this.x, y, this.width, 1, bg)
    const glyph = chat.terminal ? ">_" : provider ? usageGlyphs[provider][0]!.trim() : "⚇"
    let x = this.x + 1
    x += text(buf, x, y, glyph, 2, color(tint), bg) + 1
    text(buf, x, y, title, this.x + this.width - 7 - x, color(ink), bg, this.active)
    text(buf, this.x + this.width - 5, y, "⋯", 1, color(menuInk), bg, true)
    text(buf, this.x + this.width - 2, y, "×", 1, color(closeInk), bg, true)
  }
}

/** Reuse the visible slots and their native image caches when switching layouts. */
export class ChatPanes extends BoxRenderable {
  private readonly slots: ChatWorkspace[] = []
  private readonly terminals: TerminalPane[] = []
  private readonly lines: SplitDivider[] = []
  private readonly headers: PaneHeader[] = []
  private source?: SplitTree
  private preview?: SplitTree
  private bounds: Pane[] = []
  private readonly target: BoxRenderable

  constructor(ctx: RenderContext, private sessions: Conversations, private icons: Icons, private term: TerminalUi,
    private click: (chat: Chat, action: WorkspaceAction) => void, private resizeTree: (tree: SplitTree) => void, private project?: ChatProject) {
    super(ctx, { flexGrow: 1, flexBasis: 0 })
    this.target = new BoxRenderable(ctx, { position: "absolute", visible: false, border: true, zIndex: 12 })
    this.add(this.target)
  }

  /** The pane beside `tab` in a direction, as the user sees the panes now. */
  neighbor(tab: string, direction: SplitDirection): string | undefined {
    return paneNeighbor(this.bounds, tab, direction)
  }

  private header(): PaneHeader {
    const header = new PaneHeader(this._ctx, {
      focus: chat => this.click(chat, chat),
      menu: (chat, x, y) => this.click(chat, { contextMenu: "pane", chat, x, y }),
      close: chat => this.click(chat, { closePane: chat }),
      title: chat => {
        const id = chat.terminal?.id
        return (id === undefined ? undefined : this.term.model.find(id)?.name) ?? chat.sidebarTitle()
      },
      drag: (chat, x, y, commit) => {
        const hit = this.dropTarget(chat.layoutId, x, y, commit)
        const tree = this.source
        if (!commit || !hit || !tree || hit.tab === chat.layoutId) return
        const next = dropTab(tree, chat.layoutId, hit.tab, hit.direction)
        if (next !== tree) this.resizeTree(next)
        this.click(chat, chat)
      },
    }, this.icons.images)
    this.add(header)
    this.headers.push(header)
    return header
  }

  dropTarget(tab: string, x: number, y: number, commit: boolean) {
    const hit = this.visible ? paneDrop(this.bounds, x - this.x, y - this.y) : undefined
    if (!hit || hit.tab === tab || commit) this.target.visible = false
    else {
      this.target.borderColor = color(currentTheme().workspace.accent ?? theme.accent)
      place(this.target, hit.rect)
    }
    return hit
  }

  private newSlot(): ChatWorkspace {
    const slot = new ChatWorkspace(this._ctx, this.sessions, this.icons, action => {
      if (slot.view) this.click(slot.view, action)
    }, this.project)
    slot.position = "absolute"
    this.add(slot)
    this.slots.push(slot)
    return slot
  }

  releaseTerminals(from = 0): void {
    for (const slot of this.terminals.slice(from)) {
      slot.visible = false
      slot.view = undefined
    }
  }

  private newTerminal(): TerminalPane {
    const slot = new TerminalPane(this._ctx, this.term, () => {
      const chat = this.owners.get(slot)
      if (chat) this.click(chat, "paneTerminal")
    }, (x, y) => {
      const chat = this.owners.get(slot)
      if (chat) this.click(chat, { contextMenu: "pane", chat, x, y })
    })
    slot.position = "absolute"
    this.add(slot)
    this.terminals.push(slot)
    return slot
  }

  private readonly owners = new WeakMap<TerminalPane, Chat>()

  sync(tree: SplitTree, width: number, height: number, appearance: Appearance, typing: boolean, context: string): void {
    if (tree !== this.source) this.preview = undefined
    this.source = tree
    const { panes, dividers } = placeSplits(this.preview ?? tree, this.sessions.active.layoutId, width, height, this._ctx.terminalHeight)
    this.bounds = panes
    let chats = 0
    let terminals = 0
    let headers = 0
    // Only splits get title rows: a single pane is the tab itself.
    const titled = panes.length > 1
    for (const whole of panes) {
      const chat = this.sessions.chats.find(chat => chat.layoutId === whole.tab)
      let pane = whole
      if (titled && chat) {
        const header = this.headers[headers++] ?? this.header()
        // Two rows fit the tab bar's pictures; a short pane keeps one.
        const rows = this.icons.images && whole.height >= 14 ? 2 : 1
        header.chat = chat
        header.active = chat === this.sessions.active
        place(header, { ...whole, height: rows })
        header.requestRender()
        pane = { ...whole, y: whole.y + rows, height: whole.height - rows }
      }
      if (chat?.terminal) {
        const slot = this.terminals[terminals++] ?? this.newTerminal()
        this.owners.set(slot, chat)
        const id = chat.terminal.id
        slot.view = id === undefined ? undefined : this.term.model.find(id)
        slot.hasFocus = typing && chat === this.sessions.active
        place(slot, pane)
        continue
      }
      const slot = this.slots[chats++] ?? this.newSlot()
      slot.view = chat
      slot.hasFocus = typing && slot.view === this.sessions.active
      slot.appearance = appearance
      slot.context = context
      place(slot, pane)
    }
    for (let i = headers; i < this.headers.length; i++) {
      this.headers[i]!.visible = false
      this.headers[i]!.chat = undefined
    }
    this.releaseTerminals(terminals)
    for (let i = chats; i < this.slots.length; i++) {
      this.slots[i]!.releaseThumbnails()
      this.slots[i]!.visible = false
      this.slots[i]!.view = undefined
    }
    for (const [i, divider] of dividers.entries()) {
      if (!this.lines[i]) {
        const line = new SplitDivider(this._ctx)
        this.add(line)
        this.lines.push(line)
      }
      const line = this.lines[i]!
      line.resize = (x, y, commit) => {
        // A shell can exit while dragging. Never reinstate a superseded layout.
        if (this.source !== tree || !this.visible) return
        const next = dragSplit(tree, divider, x - this.x, y - this.y)
        if (commit) {
          this.preview = undefined
          this.resizeTree(next)
        } else if (next !== this.preview) {
          this.preview = next
          this.sync(tree, width, height, appearance, typing, context)
          this.requestRender()
        }
      }
      place(line, divider)
    }
    for (let i = dividers.length; i < this.lines.length; i++) this.lines[i]!.visible = false
  }

  anchor(action: WorkspaceAction) {
    return this.slots.find(slot => slot.visible && slot.view === this.sessions.active)?.anchor(action)
  }

  /** The guide step that the active chat shows, while its keys work. */
  guide() {
    return this.slots.find(slot => slot.visible && slot.view === this.sessions.active)?.guide
  }

  overlays(popup: ChatWorkspace["popup"]): void {
    for (const slot of this.slots) slot.popup = popup
    for (const header of this.headers) header.popup = popup
  }
}
