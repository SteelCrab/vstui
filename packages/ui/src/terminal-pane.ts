import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text, width } from "./draw"
import { t } from "./l10n"
import { bindTerminalSelection, drawTerminalScreen, type TerminalEntry } from "./terminal"
import type { TerminalUi } from "./terminal-ui"
import { color, theme } from "./theme"

/** One workspace split. Reusing this view never closes or selects a shell. */
export class TerminalPane extends Renderable {
  private entry?: TerminalEntry
  hasFocus = false

  constructor(ctx: RenderContext, private readonly terminal: TerminalUi, focus: (id?: number) => void,
    menu?: (x: number, y: number) => void) {
    super(ctx, { position: "absolute" })
    bindTerminalSelection(this, () => this.view?.screen)
    this.onMouseDown = event => {
      if (event.button === 0) focus(this.view?.id)
      if (event.button === 2 && menu) {
        event.stopPropagation()
        menu(event.x, event.y)
      }
    }
    this.onMouseScroll = event => {
      const direction = event.scroll?.direction
      const entry = this.view
      if (!entry || (direction !== "up" && direction !== "down")) return
      terminal.wheelPane(entry, direction === "up" ? -1 : 1, event.y - this.y, event.x - this.x)
    }
  }

  get view(): TerminalEntry | undefined {
    return this.entry?.exited ? undefined : this.entry
  }

  set view(entry: TerminalEntry | undefined) {
    if (entry === this.entry) return
    if (this.entry) this.terminal.releasePane(this.entry)
    this.entry = entry
    this.requestRender()
  }

  override get visible(): boolean {
    return super.visible
  }

  override set visible(value: boolean) {
    if (!value && this.entry) this.terminal.releasePane(this.entry)
    super.visible = value
  }

  protected override destroySelf(): void {
    if (this.entry) this.terminal.releasePane(this.entry)
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const entry = this.view
    if (!entry) {
      const bg = color(theme.terminalBg)
      fill(buf, this.x, this.y, this.width, this.height, bg)
      const label = ">_  " + t("Terminal") + "  ↵"
      const left = Math.max(0, Math.floor((this.width - width(label)) / 2))
      text(buf, this.x + left, this.y + Math.floor(this.height / 2), label, this.width - left,
        color(this.hasFocus ? theme.accent : theme.dim), bg, true)
      if (this.hasFocus) this._ctx.setCursorPosition(0, 0, false)
      return
    }
    this.terminal.resizePane(entry, this.width, this.height)
    const cursor = drawTerminalScreen(buf, entry.screen, this.x, this.y, this.width, this.height, this.hasFocus)
    if (!this.hasFocus) return
    if (cursor) this._ctx.setCursorPosition(cursor.x + 1, cursor.y + 1, true)
    else this._ctx.setCursorPosition(0, 0, false)
  }
}
