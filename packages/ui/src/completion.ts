// The completion list (IntelliSense): items for the word at the cursor,
// filtered as the person types, in a box under the cursor.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { CompletionApplyParams, CompletionEntry, CompletionResult } from "@vstui/protocol"
import { fill, fit, text, width } from "./draw"
import { fuzzyMatch } from "./fuzzy"
import type { KeyInput } from "./keymap"
import { color, theme } from "./theme"

export const COMPLETION_ROWS = 10
export const COMPLETION_WIDTH = 60

export type ShownItem = { item: CompletionEntry; index: number; matches: number[] }
export type CompletionIntent = "accept" | "close" | "moved"

/** A letter for LSP's `CompletionItemKind`. */
export function kindLetter(kind: number): string {
  const letters = " tmfcFvCIMpuVEkscdrfFEsoeT"
  return kind > 0 && kind < letters.length ? letters[kind]! : " "
}

/** Chars that make up a word to complete. */
export function isWordChar(ch: string): boolean {
  return /^[\p{L}\p{N}_$]$/u.test(ch)
}

export class CompletionModel {
  open = false
  bufferId = -1
  resultId = 0
  incomplete = false
  items: CompletionEntry[] = []
  shown: ShownItem[] = []
  selected = 0
  /** The word typed so far, which filters the items. */
  prefix = ""

  /** A new list. `typed` was typed after it was asked for. */
  set(bufferId: number, result: CompletionResult, typed: string): void {
    this.bufferId = bufferId
    this.resultId = result.resultId
    this.incomplete = result.isIncomplete
    this.items = result.items
    this.prefix = result.prefix + typed
    this.open = true
    this.refilter(true)
  }

  close(): void {
    this.open = false
    this.shown = []
  }

  current(): CompletionEntry | undefined {
    return this.shown[this.selected]?.item
  }

  /** What `language/completionApply` needs for the selected item. */
  accepted(): CompletionApplyParams | null {
    const shown = this.shown[this.selected]
    return shown ? { bufferId: this.bufferId, resultId: this.resultId, index: shown.index } : null
  }

  /** Text was typed. A word char filters the list (`true`); anything else
   * closes it. */
  type(typed: string): boolean {
    if (![...typed].every(isWordChar)) {
      this.close()
      return false
    }
    this.prefix += typed
    this.refilter(false)
    return this.open
  }

  /** A char was deleted before the cursor; deleting past the start of the
   * word closes the list. */
  backspace(): boolean {
    const chars = [...this.prefix]
    if (chars.length === 0) {
      this.close()
      return false
    }
    chars.pop()
    this.prefix = chars.join("")
    this.refilter(false)
    return this.open
  }

  key(k: KeyInput): CompletionIntent | null {
    switch (k.name) {
      case "escape":
        this.close()
        return "close"
      case "return":
      case "enter":
      case "tab":
        return k.shift ? null : "accept"
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        this.selected = Math.max(0, this.selected - COMPLETION_ROWS)
        return "moved"
      case "pagedown":
        this.selected = Math.min(this.shown.length - 1, this.selected + COMPLETION_ROWS)
        return "moved"
    }
    return null
  }

  private move(delta: number): CompletionIntent {
    const n = this.shown.length
    if (n > 0) this.selected = (this.selected + delta + n) % n
    return "moved"
  }

  /** Filters and sorts by the prefix: best match, then the server's
   * order (`sortText`), then the label. No match closes the list. */
  private refilter(fresh: boolean): void {
    const before = this.current()
    const matched = this.items.flatMap((item, index) => {
      const match = fuzzyMatch(this.prefix, item.filterText || item.label)
      return match ? [{ item, index, matches: this.prefix ? labelMatches(item, match.indices) : [], score: match.score }] : []
    })
    matched.sort(
      (a, b) =>
        b.score - a.score ||
        compare(a.item.sortText || a.item.label, b.item.sortText || b.item.label) ||
        compare(a.item.label, b.item.label),
    )
    this.shown = matched.map(({ item, index, matches }) => ({ item, index, matches }))
    if (this.shown.length === 0) return this.close()
    const preselect = fresh && !this.prefix ? this.shown.findIndex((s) => s.item.preselect) : -1
    const kept = fresh ? -1 : this.shown.findIndex((s) => s.item === before)
    this.selected = Math.max(0, preselect >= 0 ? preselect : this.prefix ? 0 : kept)
  }
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The matched chars in the label, when it is the text filtered on. */
function labelMatches(item: CompletionEntry, indices: number[]): number[] {
  return !item.filterText || item.filterText === item.label ? indices : []
}

/** The list, under the cursor cell or above it when there is no room. */
export class CompletionWidget extends Renderable {
  private scrollTop = 0

  constructor(
    ctx: RenderContext,
    private readonly model: CompletionModel,
    events: { accept: (index: number) => void },
  ) {
    super(ctx, { position: "absolute", top: 0, left: 0, width: COMPLETION_WIDTH, height: 3, zIndex: 16, visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y
      if (row >= 0 && this.scrollTop + row < this.model.shown.length) events.accept(this.scrollTop + row)
    }
  }

  /** Places the list for a cursor at screen cell (x, y) in `room`. */
  place(x: number, y: number, room: { x: number; y: number; width: number; height: number }): void {
    const rows = Math.min(COMPLETION_ROWS, this.model.shown.length) + (this.detail() ? 1 : 0)
    const w = Math.max(20, Math.min(COMPLETION_WIDTH, room.width))
    const below = room.y + room.height - y - 1
    this.width = w
    this.height = Math.max(1, rows)
    this.left = Math.max(room.x, Math.min(x - 2, room.x + room.width - w))
    this.top = below >= rows || below >= y - room.y ? y + 1 : y - this.height
  }

  /** The first line of the selected item's documentation, under the list
   * (its detail is in its row already). */
  private detail(): string {
    return (this.model.current()?.documentation?.trim().split("\n")[0] ?? "").trim()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.suggestBg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const { shown, selected } = this.model
    const detail = this.detail()
    const visible = this.height - (detail ? 1 : 0)
    if (selected < this.scrollTop) this.scrollTop = selected
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    for (let row = 0; row < visible; row++) {
      const s = shown[this.scrollTop + row]
      if (!s) break
      const y = this.y + row
      const isSelected = this.scrollTop + row === selected
      const rowBg = color(isSelected ? theme.suggestSelectedBg : theme.suggestBg)
      const rowFg = isSelected ? theme.suggestSelectedFg : theme.suggestFg
      fill(buf, this.x, y, this.width, 1, rowBg)
      buf.drawText(kindLetter(s.item.kind), this.x + 1, y, color(theme.accent), rowBg)
      const hit = new Set(s.matches)
      let used = 0
      let i = 0
      const room = this.width - 4
      for (const ch of s.item.label) {
        const w = width(ch)
        if (used + w > room) break
        buf.drawText(ch, this.x + 3 + used, y, color(hit.has(i) ? theme.suggestHighlight : rowFg), rowBg, hit.has(i) ? 1 : 0)
        used += w
        i++
      }
      const itemDetail = s.item.detail ? fit(s.item.detail.replace(/\s+/g, " "), this.width - 6 - used) : ""
      if (itemDetail) buf.drawText(itemDetail, this.x + this.width - 1 - width(itemDetail), y, color(theme.dim), rowBg)
    }
    if (detail) text(buf, this.x + 1, this.y + this.height - 1, detail.replace(/\s+/g, " "), this.width - 2, color(theme.dim), bg)
  }
}
