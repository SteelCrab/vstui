// Signature help (parameter hints): the signature of the call at the
// cursor, its active parameter marked, in a box above the cursor.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { SignatureHelpResult, SignatureItem } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import { hoverLines, markdownToText, type HoverLine } from "./hover"
import type { KeyInput } from "./keymap"
import { color, theme } from "./theme"

export const SIGNATURE_WIDTH = 72
/** The most rows of the box, its border left out. */
export const SIGNATURE_HEIGHT = 8

/** A piece of a label line: the active parameter is drawn marked. */
export type LabelPiece = { text: string; active: boolean }

export type SignatureView = {
  /** "1/3" with more than one signature. */
  counter: string
  label: LabelPiece[][]
  /** The active parameter's documentation, then the signature's. */
  docs: HoverLine[]
}

/** The active parameter of a signature: its own, else the result's. */
export function activeParameter(help: SignatureHelpResult, index: number): number | null {
  const signature = help.signatures[index]
  const active = signature?.activeParameter ?? help.activeParameter ?? null
  return active !== null && signature && active < signature.parameters.length ? active : null
}

/** The label in lines of at most `max` cells, broken after ", " where it
 * can, else anywhere; the chars of the active parameter are marked. */
export function labelLines(signature: SignatureItem, active: number | null, max: number): LabelPiece[][] {
  const param = active !== null ? signature.parameters[active] : undefined
  const chars = [...signature.label.replace(/\s/g, " ")]
  const isActive = (i: number) => !!param && param.start < param.end && i >= param.start && i < param.end
  // Line breaks: after the last ", " or "(" that fits, else where it fills.
  const lines: number[][] = []
  let start = 0
  while (start < chars.length) {
    let used = 0
    let end = start
    while (end < chars.length && used + width(chars[end]!) <= max) used += width(chars[end++]!)
    if (end === start) end = start + 1
    if (end < chars.length) {
      for (let i = end; i > start + 1; i--) {
        if ((chars[i - 1] === " " && chars[i - 2] === ",") || chars[i - 1] === "(") {
          end = i
          break
        }
      }
    }
    lines.push(Array.from({ length: end - start }, (_, k) => start + k))
    start = end
  }
  return lines.map((indices) => {
    const pieces: LabelPiece[] = []
    for (const i of indices) {
      const active = isActive(i)
      const last = pieces[pieces.length - 1]
      if (last && last.active === active) last.text += chars[i]
      else pieces.push({ text: chars[i]!, active })
    }
    return pieces
  })
}

/** What the box shows for signature `index`, in `max` cells. */
export function signatureView(help: SignatureHelpResult, index: number, max: number): SignatureView | null {
  const signature = help.signatures[index]
  if (!signature) return null
  const counter = help.signatures.length > 1 ? `${index + 1}/${help.signatures.length}` : ""
  const active = activeParameter(help, index)
  // The counter takes the start of the first line, as VS Code's arrows.
  const room = Math.max(8, max - (counter ? width(counter) + 1 : 0))
  const label = labelLines(signature, active, room)
  const docs: HoverLine[] = []
  const paramDoc = active !== null ? signature.parameters[active]?.documentation : undefined
  if (paramDoc?.text.trim()) docs.push(...markdownToText(paramDoc.text, paramDoc.markdown))
  const doc = signature.documentation
  if (doc?.text.trim()) {
    if (docs.length > 0) docs.push({ text: "", kind: "text" })
    docs.push(...markdownToText(doc.text, doc.markdown))
  }
  return { counter, label, docs: hoverLines(docs, max) }
}

export class SignatureHelpModel {
  open = false
  bufferId = -1
  help: SignatureHelpResult = { signatures: [], activeSignature: 0 }
  /** The signature shown. */
  index = 0
  /** Up and Down past the last signature go to the first. */
  cycle = true
  /** The screen cell it shows above. */
  anchor = { row: 0, col: 0 }

  show(bufferId: number, help: SignatureHelpResult, anchor: { row: number; col: number }): void {
    // The same call again keeps the signature the person chose.
    const same = this.open && this.bufferId === bufferId && sameLabels(this.help, help)
    this.bufferId = bufferId
    this.help = help
    this.open = help.signatures.length > 0
    this.index = same ? Math.min(this.index, help.signatures.length - 1) : Math.max(0, Math.min(help.activeSignature, help.signatures.length - 1))
    this.anchor = anchor
  }

  close(): void {
    this.open = false
  }

  /** Up or Down moves among the signatures; `true` when it took the key. */
  move(delta: number): boolean {
    const n = this.help.signatures.length
    if (!this.open || n < 2) return false
    const next = this.index + delta
    if (next < 0 || next >= n) {
      if (!this.cycle) {
        this.close()
        return true
      }
      this.index = (next + n) % n
    } else this.index = next
    return true
  }

  /** A key while it is open: Escape closes it; Up and Down (Alt+Up and
   * Alt+Down while the completion list takes Up and Down) choose the
   * signature. `false` lets the key through. */
  key(k: KeyInput, completionOpen: boolean): boolean {
    if (!this.open) return false
    if (k.name === "escape" && !completionOpen) {
      this.close()
      return true
    }
    if (k.name !== "up" && k.name !== "down") return false
    const alt = k.meta || k.option
    if (completionOpen !== alt || k.ctrl || k.shift) return false
    return this.move(k.name === "up" ? -1 : 1)
  }
}

function sameLabels(a: SignatureHelpResult, b: SignatureHelpResult): boolean {
  return a.signatures.length === b.signatures.length && a.signatures.every((s, i) => s.label === b.signatures[i]?.label)
}

/** The box, above the cursor; below it when there is no room above. */
export class SignatureHelpWidget extends Renderable {
  private view: SignatureView | null = null

  constructor(
    ctx: RenderContext,
    private readonly model: SignatureHelpModel,
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: 10, height: 3, zIndex: 16, visible: false })
  }

  /** Places the box for the cursor at screen cell (x, y) in `room`; it
   * keeps out of `avoid` (the completion list's rows) when it can. */
  place(x: number, y: number, room: { x: number; y: number; width: number; height: number }, avoid: { top: number; height: number } | null): void {
    const max = Math.max(10, Math.min(SIGNATURE_WIDTH, room.width - 2))
    const view = signatureView(this.model.help, this.model.index, max)
    this.view = view
    if (!view) return
    const counterWidth = view.counter ? width(view.counter) + 1 : 0
    const widest = Math.max(
      ...view.label.map((line, i) => line.reduce((sum, p) => sum + width(p.text), 0) + (i === 0 ? counterWidth : 0)),
      ...view.docs.map((l) => (l.kind === "rule" ? 1 : width(l.text))),
    )
    const inner = Math.max(1, Math.min(max, widest))
    const want = Math.min(SIGNATURE_HEIGHT, view.label.length + (view.docs.length > 0 ? 1 + view.docs.length : 0)) + 2
    let above = y - room.y
    let upEnd = y
    let below = room.y + room.height - y - 1
    let downTop = y + 1
    // The completion list is below the cursor: under it, if not above.
    if (avoid && avoid.top > y) {
      downTop = avoid.top + avoid.height
      below = room.y + room.height - downTop
    }
    if (avoid && avoid.top < y) {
      upEnd = avoid.top
      above = upEnd - room.y
    }
    const up = above >= want || above >= below
    const h = Math.max(3, Math.min(want, up ? above : below))
    this.width = inner + 2
    this.height = h
    this.left = Math.max(room.x, Math.min(x - 1, room.x + room.width - this.width))
    this.top = up ? Math.max(room.y, upEnd - h) : Math.min(downTop, room.y + room.height - h)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const view = this.view
    if (!view) return
    const bg = color(theme.hoverBg)
    const border = color(theme.hoverBorder)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const inner = this.width - 2
    buf.drawText(`╭${"─".repeat(inner)}╮`, this.x, this.y, border, bg)
    buf.drawText(`╰${"─".repeat(inner)}╯`, this.x, this.y + this.height - 1, border, bg)
    const rows = this.height - 2
    for (let row = 0; row < rows; row++) {
      buf.drawText("│", this.x, this.y + 1 + row, border, bg)
      buf.drawText("│", this.x + this.width - 1, this.y + 1 + row, border, bg)
    }
    let row = 0
    for (const [i, line] of view.label.entries()) {
      if (row >= rows) return
      let x = this.x + 1
      if (i === 0 && view.counter) {
        buf.drawText(view.counter, x, this.y + 1 + row, color(theme.dim), bg)
        x += width(view.counter) + 1
      }
      for (const piece of line) {
        const fg = color(piece.active ? theme.hoverHighlight : theme.hoverFg)
        // Bold and underlined, as the terminal cannot draw VS Code's own mark.
        buf.drawText(piece.text, x, this.y + 1 + row, fg, bg, piece.active ? 1 | 8 : 0)
        x += width(piece.text)
      }
      row++
    }
    if (view.docs.length === 0 || row >= rows) return
    buf.drawText("─".repeat(inner), this.x + 1, this.y + 1 + row, border, bg)
    row++
    for (const line of view.docs) {
      if (row >= rows) return
      const fg = color(line.kind === "code" ? theme.accent : line.kind === "rule" ? theme.hoverBorder : theme.hoverFg)
      text(buf, this.x + 1, this.y + 1 + row, line.kind === "rule" ? "─".repeat(inner) : line.text, inner, fg, bg)
      row++
    }
  }
}
