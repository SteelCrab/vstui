// The rename box (F2): the new name for the symbol at the cursor.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { fill, text } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { LineInput } from "./line-input"
import { color, theme } from "./theme"

export const RENAME_WIDTH = 34

export class RenameModel {
  open = false
  readonly input = new LineInput()
  /** The name it started with. */
  from = ""

  show(name: string): void {
    this.open = true
    this.from = name
    this.input.set(name)
  }

  /** "rename" with a new name, "close", or `null` for an edit. */
  key(k: KeyInput): "rename" | "close" | null {
    if (k.name === "escape") {
      this.open = false
      return "close"
    }
    if (k.name === "return" || k.name === "enter") {
      this.open = false
      const name = this.input.text.trim()
      return name && name !== this.from ? "rename" : "close"
    }
    this.input.key(k)
    return null
  }
}

export class RenameWidget extends Renderable {
  constructor(
    ctx: RenderContext,
    private readonly model: RenameModel,
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: RENAME_WIDTH, height: 2, zIndex: 17, visible: false })
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.widget)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x, this.y, 1, this.height, color(theme.accent))
    const fieldBg = color(theme.inputFocused)
    const w = this.width - 3
    fill(buf, this.x + 2, this.y, w, 1, fieldBg)
    const view = this.model.input.view(w - 1)
    buf.drawText(view.text, this.x + 2, this.y, color(theme.bright), fieldBg)
    text(buf, this.x + 2, this.y + 1, t("Enter to rename, Esc to cancel"), w, color(theme.dim), bg)
    this._ctx.setCursorPosition(this.x + 2 + view.cursor + 1, this.y + 1, true)
  }
}
