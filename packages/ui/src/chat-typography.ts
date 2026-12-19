import { rgbToHex, TextAttributes, type RGBA, type Renderable, type RenderContext } from "@opentui/core"
import type { FileRange } from "./chat-resources"
import { chars, width } from "./draw"
import { currentLocale } from "./l10n"
import { font, WorkspaceGraphic } from "./workspace-graphic"
import type { Appearance } from "./workspace-layout"

const hangul = /\p{Script=Hangul}/u

/** Keep terminal hit testing, wrapping and selection in cells. A graphic covers
 * only the text run it represents, never the terminal's active cursor cell. */
export class ChatTypography {
  private readonly slots: { key: string; graphic: WorkspaceGraphic }[] = []
  private readonly pending: { key: string; draw: (graphic: WorkspaceGraphic) => void }[] = []
  private used = 0

  constructor(private ctx: RenderContext, private owner: Renderable) {}

  applies(value: string, appearance: Appearance): boolean {
    return !!value && (currentLocale() === "ko" || !!appearance.fontFamily || !!appearance.fontScale || hangul.test(value))
  }

  draw(x: number, y: number, value: string, fg: RGBA, bg: RGBA, attrs = 0,
    { cursor, links }: { cursor?: number; links?: readonly FileRange[] } = {}): void {
    const cells = width(value)
    if (cells < 1 || !value.trim() || this.used + this.pending.length >= Math.max(16, 3 * this.owner.height)) return
    if (cursor !== undefined && cursor < cells) {
      let at = 0
      let index = 0
      for (const glyph of chars(value)) {
        const next = at + width(glyph)
        if (cursor >= at && cursor < next) {
          this.draw(x, y, value.slice(0, index), fg, bg, attrs)
          this.draw(x + next, y, value.slice(index + glyph.length), fg, bg, attrs)
          return
        }
        index += glyph.length
        at = next
      }
      return
    }
    const ink = rgbToHex(fg)
    const background = rgbToHex(bg)
    const underlines = links?.map(link => link.start + ":" + link.cells).join(",") ?? ""
    const key = attrs + "|" + ink + "|" + background + "|" + underlines + "|" + value
    const draw = (graphic: WorkspaceGraphic) => graphic.draw(x, y, cells, 1, key, (ctx, w, h) => {
      ctx.font = (attrs & TextAttributes.ITALIC ? "italic " : "") + font(15, attrs & TextAttributes.BOLD ? 700 : 500)
      ctx.textAlign = "center"
      ctx.fillStyle = ink
      let at = 0
      for (const glyph of chars(value)) {
        const size = width(glyph) * 9
        if (size && glyph !== " ") ctx.fillText(glyph, at + size / 2, h / 2, size)
        at += size
      }
      if (attrs & TextAttributes.UNDERLINE) ctx.fillRect(0, h - 1, w, 1)
      for (const link of links ?? []) ctx.fillRect(link.start * 9, h - 1, link.cells * 9, 1)
      if (attrs & TextAttributes.STRIKETHROUGH) ctx.fillRect(0, h / 2, w, 1)
    }, background)

    // Claim matching runs first, including duplicates at different positions.
    // New content must not evict a later row when scrolling in either direction.
    for (let i = this.used; i < this.slots.length; i++) {
      const slot = this.slots[i]!
      if (slot.key !== key) continue
      this.slots[i] = this.slots[this.used]!
      this.slots[this.used++] = slot
      draw(slot.graphic)
      return
    }
    this.pending.push({ key, draw })
  }

  finish(): void {
    for (const { key, draw } of this.pending) {
      const slot = this.slots[this.used] ??= { key, graphic: new WorkspaceGraphic(this.ctx, this.owner, true) }
      this.used++
      slot.key = key
      draw(slot.graphic)
    }
    this.pending.length = 0
    for (let i = this.used; i < this.slots.length; i++) this.slots[i]!.graphic.hide()
    this.used = 0
  }

  dispose(): void {
    for (const slot of this.slots) slot.graphic.dispose()
  }
}
