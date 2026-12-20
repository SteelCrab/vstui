import type { SKRSContext2D } from "@napi-rs/canvas"
import type { TranscriptLine } from "./agents-view"
import { chars, width } from "./draw"

type Point = { row: number; cell: number }
type Row = { left: number; line: TranscriptLine }

/** Inclusive terminal cells, snapped outwards to whole graphemes. */
function fragment(text: string, from: number, to: number) {
  let at = 0
  let left = 0
  let value = ""
  for (const ch of chars(text)) {
    const next = at + width(ch)
    if (at > to) break
    if (next <= from) left = next
    else value += ch
    at = next
  }
  return { left, value }
}

/** Keep endpoints in transcript coordinates so scrolling doesn't change the selection. */
export class TranscriptSelection {
  private origin?: Point
  private end?: Point
  private first = 0
  private top = 0
  private columns = 0
  private rows: Row[] = []
  private dragging = false

  frame(first: number, top: number, columns: number): void {
    if (columns !== this.columns) this.clear()
    this.first = first
    this.top = top
    this.columns = columns
    this.rows.length = 0
  }

  row(left: number, line: TranscriptLine) {
    const index = this.first + this.rows.length
    this.rows.push({ left, line })
    return line.entry && this.contains(index) ? this.slice(index, line.text) : undefined
  }

  clear(): void {
    this.origin = this.end = undefined
    this.dragging = false
  }

  get active(): boolean { return !!this.end }

  start(x: number, y: number): void {
    this.clear()
    const i = y - this.top
    const row = this.rows[i]
    if (!row?.line.entry) return
    this.origin = { row: this.first + i, cell: x - row.left }
    this.dragging = true
  }

  drag(x: number, y: number, finish: boolean): number {
    if (!this.dragging || !this.origin || !this.rows.length) return 0
    const i = Math.max(0, Math.min(this.rows.length - 1, y - this.top))
    const above = y < this.top
    const below = y >= this.top + this.rows.length
    this.end = { row: this.first + i, cell: above ? 0 : below ? this.columns : x - this.rows[i]!.left }
    this.dragging = !finish
    return finish ? 0 : above ? -1 : below ? 1 : 0
  }

  contains(row: number): boolean {
    const a = this.origin
    const b = this.end
    return !!a && !!b && row >= Math.min(a.row, b.row) && row <= Math.max(a.row, b.row)
  }

  private slice(row: number, text: string) {
    const a = this.origin!
    const b = this.end!
    const forward = a.row < b.row || (a.row === b.row && a.cell <= b.cell)
    const [start, end] = forward ? [a, b] : [b, a]
    return fragment(text, row === start.row ? start.cell : 0, row === end.row ? end.cell : Infinity)
  }

  selected(lines: TranscriptLine[], entry?: TranscriptLine["entry"]): string {
    if (!this.origin || !this.end) return ""
    let included = entry === undefined
    let text = ""
    let previous: TranscriptLine | undefined
    const stop = Math.min(lines.length - 1, Math.max(this.origin.row, this.end.row))
    for (let i = Math.min(this.origin.row, this.end.row); i <= stop; i++) {
      const line = lines[i]!
      if (!line.entry) continue
      if (line.entry === entry) included = true
      if (previous) {
        if (previous.entry !== line.entry) text += "\n\n"
        else if (!line.continued) text += "\n"
        else if (line.spaceBefore) text += " "
      }
      text += this.slice(i, line.text).value
      previous = line
    }
    return included ? text : ""
  }
}

export function messageIcons(ctx: SKRSContext2D, copy: string, add?: string): void {
  ctx.save()
  ctx.lineWidth = 1.5
  ctx.lineJoin = ctx.lineCap = "round"
  ctx.strokeStyle = copy
  ctx.beginPath()
  ctx.roundRect(10.5, 6, 10, 10, 2)
  ctx.moveTo(16, 4)
  ctx.quadraticCurveTo(16, 2, 14, 2)
  ctx.lineTo(8.5, 2)
  ctx.quadraticCurveTo(6.5, 2, 6.5, 4)
  ctx.lineTo(6.5, 10)
  ctx.quadraticCurveTo(6.5, 12, 8.5, 12)
  ctx.stroke()
  if (!add) return ctx.restore()

  ctx.strokeStyle = add
  ctx.beginPath()
  ctx.moveTo(36, 2)
  ctx.lineTo(45, 2)
  ctx.quadraticCurveTo(48, 2, 48, 5)
  ctx.lineTo(48, 11)
  ctx.quadraticCurveTo(48, 14, 45, 14)
  ctx.lineTo(39.5, 14)
  ctx.lineTo(35, 16.5)
  ctx.lineTo(35, 14)
  ctx.quadraticCurveTo(33, 13.5, 33, 11)
  ctx.lineTo(33, 5)
  ctx.quadraticCurveTo(33, 2, 36, 2)
  ctx.closePath()
  ctx.moveTo(38, 8)
  ctx.lineTo(43, 8)
  ctx.moveTo(40.5, 5.5)
  ctx.lineTo(40.5, 10.5)
  ctx.stroke()
  ctx.restore()
}
