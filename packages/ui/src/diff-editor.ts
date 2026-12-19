// A comparison owns no editor buffers. Inactive tabs keep just the
// source, display preferences and navigation position.
import type { DiffResult, DiffSource } from "@vstui/protocol"
import { basename } from "node:path"
import { width } from "./draw"
import { t } from "./l10n"
import { plainName } from "./symbols"

export type DiffCommand = "saved" | "compare" | "select" | "selected" | "next" | "previous" | "layout" | "whitespace" | "open" | "refresh" | "swap" | "git"
export type DiffTab = {
  source: DiffSource
  target: string
  title?: string
  split?: boolean
  trim?: boolean
  clean?: boolean
  cursor?: number
  horizontal?: number
}

export function labels(tab: DiffTab): [string, string] {
  const s = tab.source
  if (s.kind === "files") {
    const same = basename(s.original) === basename(s.modified)
    return [plainName(same ? s.original : basename(s.original)), plainName(same ? s.modified : basename(s.modified))]
  }
  if (s.kind === "saved") return [t("Saved"), t("Current")]
  if (s.staged) return ["HEAD", t("Index")]
  return [s.change.kind === "conflict" ? t("Ours") : t("Index"), t("Working Tree")]
}

export function diffTitle(tab: DiffTab): string {
  if (tab.title) return plainName(tab.title)
  const s = tab.source
  const name = plainName(basename(tab.target))
  if (s.kind === "files") return plainName(basename(s.original)) + " ↔ " + name
  if (s.kind === "saved") return name + " ↔ " + t("Saved")
  return name + " (" + (s.staged ? t("Index") : t("Working Tree")) + ")"
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Clip only at cell boundaries. Do not split a wide grapheme or let
 * control bytes move the terminal cursor. */
export function diffText(line: string, offset: number, cells: number, tabSize: number): string {
  if (cells <= 0) return ""
  if (!/[^\x20-\x7e]/.test(line)) return line.slice(offset, offset + cells)
  let x = 0
  let out = ""
  for (const { segment } of segmenter.segment(line)) {
    const tab = segment === "\t"
    const s = tab ? " ".repeat(tabSize - x % tabSize) : segment.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    const size = width(s)
    const end = x + size
    if (end > offset) {
      const visible = Math.min(end, offset + cells) - Math.max(x, offset)
      out += visible === size ? s : x < offset || tab ? " ".repeat(visible) : ""
    }
    x = end
    if (x >= offset + cells) break
  }
  return out
}

type Comparison = Extract<DiffResult, { kind: "text" }>
type Row = { left: number | null; right: number | null; changed: boolean; pair: number | null }

function lines(s: string): string[] {
  if (!s) return []
  return (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n")
}

export class DiffModel {
  readonly left: string[]
  readonly right: string[]
  readonly changes: number[] = []
  readonly added: number
  readonly removed: number
  length = 0
  cursor = 0
  top = 0
  horizontal = 0
  split = false
  height = 1
  private ready = false

  constructor(readonly result: Comparison) {
    this.left = lines(result.original)
    this.right = lines(result.modified)
    this.added = result.hunks.reduce((n, h) => n + h.modifiedCount, 0)
    this.removed = result.hunks.reduce((n, h) => n + h.originalCount, 0)
  }

  /** Map only the hunk starts. There is no row object per line in a large file. */
  layout(split: boolean, height: number): void {
    this.height = Math.max(1, height)
    if (this.ready && this.split === split) return this.move(this.cursor)
    const index = this.ready ? this.index(this.cursor) : 0
    const offset = this.cursor - (this.changes[index] ?? 0)
    const wasInline = this.ready && !this.split
    this.split = split
    this.changes.length = 0
    let extra = 0
    for (const h of this.result.hunks) {
      this.changes.push(h.originalStart + extra)
      extra += split ? Math.max(0, h.modifiedCount - h.originalCount) : h.modifiedCount
    }
    this.length = this.left.length + extra
    const h = this.result.hunks[index]
    let delta = offset
    if (this.ready && h) {
      if (offset >= h.originalCount + (wasInline ? h.modifiedCount : Math.max(0, h.modifiedCount - h.originalCount))) {
        delta += (split ? -1 : 1) * Math.min(h.originalCount, h.modifiedCount)
      } else if (wasInline && offset >= h.originalCount) delta -= h.originalCount
      else if (split === false && offset >= h.originalCount) delta += h.originalCount
    }
    this.ready = true
    this.move((this.changes[index] ?? 0) + delta, true)
  }

  /** The last change at or above this display row. */
  index(row = this.cursor): number {
    let lo = 0
    let hi = this.changes.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.changes[mid]! <= row) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }

  row(n: number): Row {
    const i = this.index(n)
    const h = this.result.hunks[i]
    if (!h) return { left: n, right: n, changed: false, pair: null }
    const offset = n - this.changes[i]!
    const { originalCount: a, modifiedCount: b, originalStart: x, modifiedStart: y } = h
    const after = offset - (this.split ? Math.max(a, b) : a + b)
    if (after >= 0) return { left: x + a + after, right: y + b + after, changed: false, pair: null }
    const j = this.split ? offset : offset - a
    const left = offset < a ? x + offset : null
    const right = j >= 0 && j < b ? y + j : null
    const pair = left !== null ? (offset < b ? y + offset : null) : (j < a ? x + j : null)
    return { left, right, changed: true, pair }
  }

  /** Removed lines point to their replacement or the surviving line beside them. */
  target(): number {
    const row = this.row(this.cursor)
    const h = this.result.hunks[this.index()]
    return Math.max(0, Math.min(this.right.length - 1, row.right ?? row.pair ?? (h ? h.modifiedStart + h.modifiedCount : 0)))
  }

  jump(by: 1 | -1): void {
    const n = this.changes.length
    if (!n) return
    const i = this.index()
    const next = by === 1 ? i + 1 : i < 0 ? n - 1 : i - 1
    this.move(this.changes[(next + n) % n]!, true)
  }

  move(row: number, center = false): void {
    this.cursor = Math.max(0, Math.min(this.length - 1, row))
    const top = center ? this.cursor - Math.floor(this.height / 3) : Math.max(this.cursor - this.height + 1, Math.min(this.top, this.cursor))
    this.top = Math.max(0, Math.min(top, this.length - this.height))
  }
}
