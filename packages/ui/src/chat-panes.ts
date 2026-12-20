import type { ChatProject } from "./chat-thumbnails"
import { BoxRenderable, Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { ChatWorkspace, type Chat, type Conversations, type WorkspaceAction } from "./agent-workspace"
import type { Appearance } from "./chat-appearance"
import { TerminalPane } from "./terminal-pane"
import type { TerminalUi } from "./terminal-ui"
import type { Icons } from "./panels"
import { dragSplit, paneDrop, placeSplits, type Pane, type SplitTree } from "./split-tree"
import { color, currentTheme, theme } from "./theme"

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

/** Reuse the visible slots and their native image caches when switching layouts. */
export class ChatPanes extends BoxRenderable {
  private readonly slots: ChatWorkspace[] = []
  private readonly terminals: TerminalPane[] = []
  private readonly lines: SplitDivider[] = []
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
    for (const pane of panes) {
      const chat = this.sessions.chats.find(chat => chat.layoutId === pane.tab)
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
  }
}
