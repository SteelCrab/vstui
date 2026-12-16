// The picker for quick open, the command palette, the symbols of the
// editor (`@`) and lists such as references: a query line over a list.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { FileMatch, SymbolItem } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import { fuzzyMatch } from "./fuzzy"
import type { KeyInput } from "./keymap"
import { LineInput } from "./line-input"
import { color, theme } from "./theme"

export type PickerItem = {
  /** What accepting the item means: a relative path, a command title, or
   * an index into a list. */
  id: string
  label: string
  /** Char indices of `label` that the query matched. */
  labelMatches: number[]
  detail?: string
  detailMatches?: number[]
  keys?: string
}

export type PickerIntent = "change" | "accept" | "close"

export class PickerModel {
  open = false
  readonly input = new LineInput()
  items: PickerItem[] = []
  selected = 0
  /** A list given to pick from, which the picker filters itself. */
  private list: { placeholder: string; items: PickerItem[] } | null = null
  /** A question that takes the typed text, such as a new name. */
  private prompt: { placeholder: string; hint: string } | null = null

  show(text: string): void {
    this.open = true
    this.list = null
    this.prompt = null
    this.input.set(text)
    this.setItems([])
  }

  /** Asks for text, starting with `value`; accepting takes `input.text`. */
  showPrompt(placeholder: string, value: string, hint: string): void {
    this.show(value)
    this.prompt = { placeholder, hint }
  }

  /** The line under the input of a prompt. */
  hint(): string {
    return this.prompt?.hint ?? ""
  }

  /** Shows `items` to pick from, such as the references of a symbol. */
  showList(placeholder: string, items: PickerItem[]): void {
    this.show("")
    this.list = { placeholder, items }
    this.setItems(items)
  }

  /** The given list, filtered by the query. */
  filterList(): PickerItem[] {
    return filterItems(this.query(), this.list?.items ?? [])
  }

  placeholder(): string {
    if (this.prompt) return this.prompt.placeholder
    if (this.list) return this.list.placeholder
    return this.mode === "symbols" ? "Go to symbol in editor." : "Go to file. Type > for commands, @ for symbols."
  }

  setItems(items: PickerItem[]): void {
    this.items = items
    this.selected = 0
  }

  /** A query that starts with `>` lists commands, `@` the symbols of the
   * editor; any other lists files. */
  get mode(): "files" | "commands" | "symbols" | "list" | "prompt" {
    if (this.prompt) return "prompt"
    if (this.list) return "list"
    const text = this.input.text
    return text.startsWith(">") ? "commands" : text.startsWith("@") ? "symbols" : "files"
  }

  query(): string {
    const text = this.input.text
    return (this.mode === "commands" || this.mode === "symbols" ? text.slice(1) : text).trim()
  }

  current(): PickerItem | undefined {
    return this.items[this.selected]
  }

  key(k: KeyInput): PickerIntent | null {
    switch (k.name) {
      case "escape":
        return "close"
      case "return":
      case "enter":
        return "accept"
      case "up":
        return this.move(-1)
      case "down":
        return this.move(1)
      case "pageup":
        this.selected = Math.max(0, this.selected - PICKER_ROWS)
        return null
      case "pagedown":
        this.selected = Math.max(0, Math.min(this.items.length - 1, this.selected + PICKER_ROWS))
        return null
    }
    const before = this.input.text
    this.input.key(k)
    return this.input.text !== before ? "change" : null
  }

  /** Moves the selection, wrapping at both ends. */
  private move(delta: number): null {
    const n = this.items.length
    if (n > 0) this.selected = (this.selected + delta + n) % n
    return null
  }
}

/** A file match as a picker item: the file name, then its folder. */
export function fileItem(m: FileMatch): PickerItem {
  // Shown composed (NFC), as the indices count; opened by the path as stored.
  const chars = [...m.path.normalize("NFC")]
  const slash = chars.lastIndexOf("/")
  const nameStart = slash + 1
  return {
    id: m.path,
    label: chars.slice(nameStart).join(""),
    labelMatches: m.indices.filter((i) => i >= nameStart).map((i) => i - nameStart),
    detail: slash >= 0 ? chars.slice(0, slash).join("") : "",
    detailMatches: m.indices.filter((i) => i < slash),
  }
}

/** Items that match the query, best first; all, in order, without one. */
export function filterItems(query: string, items: PickerItem[]): PickerItem[] {
  if (!query) return items
  return items
    .flatMap((item, order) => {
      const match = fuzzyMatch(query, item.label)
      return match ? [{ item, order, match }] : []
    })
    .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
    .map(({ item, match }) => ({ ...item, labelMatches: match.indices }))
}

const SYMBOL_KINDS = [
  "", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum",
  "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key",
  "null", "enum member", "struct", "event", "operator", "type parameter",
]

/** A symbol of the editor as a picker item; `index` names it. */
export function symbolItem(symbol: SymbolItem, index: number): PickerItem {
  const detail = [SYMBOL_KINDS[symbol.kind] ?? "", symbol.detail?.replace(/\s+/g, " ") ?? "", String(symbol.line + 1)]
  return {
    id: String(index),
    label: `${"  ".repeat(symbol.depth)}${symbol.name}`,
    labelMatches: [],
    detail: detail.filter((d) => d).join(" · "),
    detailMatches: [],
  }
}

/** Rows of items shown at once. */
export const PICKER_ROWS = 10
export const PICKER_WIDTH = 80

export class PickerView extends Renderable {
  private scrollTop = 0

  constructor(
    ctx: RenderContext,
    private readonly model: PickerModel,
    events: { accept: (index: number) => void },
  ) {
    super(ctx, { position: "absolute", top: 1, left: 0, width: PICKER_WIDTH, height: 2, zIndex: 20, visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - 1
      if (row >= 0 && this.scrollTop + row < this.model.items.length) events.accept(this.scrollTop + row)
    }
  }

  /** Rows the picker needs: the query line and at least one list row. */
  rows(): number {
    return 1 + Math.max(1, Math.min(PICKER_ROWS, this.model.items.length))
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.widget)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    this.drawQuery(buf)

    const { items, selected } = this.model
    const visible = this.height - 1
    if (selected < this.scrollTop) this.scrollTop = selected
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    if (items.length === 0) {
      const empty = this.model.hint() || (this.model.query() ? "No results" : "")
      text(buf, this.x + 2, this.y + 1, empty, this.width - 3, color(theme.faint), bg)
      return
    }
    for (let row = 0; row < visible; row++) {
      const index = this.scrollTop + row
      const item = items[index]
      if (!item) break
      this.drawItem(buf, this.y + 1 + row, item, index === selected)
    }
  }

  private drawQuery(buf: OptimizedBuffer): void {
    const fieldBg = color(theme.inputFocused)
    const w = this.width - 2
    fill(buf, this.x + 1, this.y, w, 1, fieldBg)
    const view = this.model.input.view(w - 2)
    if (view.text) buf.drawText(view.text, this.x + 2, this.y, color(theme.bright), fieldBg)
    else text(buf, this.x + 2, this.y, this.model.placeholder(), w - 2, color(theme.faint), fieldBg)
    this._ctx.setCursorPosition(this.x + 2 + view.cursor + 1, this.y + 1, true)
  }

  private drawItem(buf: OptimizedBuffer, y: number, item: PickerItem, selected: boolean): void {
    const bg = color(selected ? theme.treeSelectedFocused : theme.widget)
    fill(buf, this.x, y, this.width, 1, bg)
    const keys = item.keys ?? ""
    const keysWidth = keys ? width(keys) + 2 : 0
    const room = this.width - 3 - keysWidth
    let x = this.x + 2
    x += matched(buf, x, y, item.label, item.labelMatches, room, color(theme.bright), bg)
    if (item.detail) matched(buf, x + 1, y, item.detail, item.detailMatches ?? [], this.x + 2 + room - x - 1, color(theme.dim), bg)
    if (keys) buf.drawText(keys, this.x + this.width - keysWidth, y, color(theme.dim), bg)
  }
}

/** Draws text with the matched chars in the accent color. Returns the cells used. */
function matched(buf: OptimizedBuffer, x: number, y: number, s: string, matches: number[], max: number, fg: RGBA, bg: RGBA): number {
  const hit = new Set(matches)
  let used = 0
  let i = 0
  for (const ch of s) {
    const w = width(ch)
    if (used + w > max) break
    buf.drawText(ch, x + used, y, hit.has(i) ? color(theme.accent) : fg, bg, hit.has(i) ? 1 : 0)
    used += w
    i++
  }
  return used
}
