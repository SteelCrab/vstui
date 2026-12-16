// The picker for quick open and the command palette: a query line over a list.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { FileMatch } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import { fuzzyMatch } from "./fuzzy"
import type { KeyInput } from "./keymap"
import { LineInput } from "./line-input"
import { color, theme } from "./theme"

export type PickerItem = {
  /** What accepting the item means: a relative path or a command title. */
  id: string
  label: string
  /** Char indices of `label` that the query matched. */
  labelMatches: number[]
  detail?: string
  detailMatches?: number[]
  keys?: string
}

export type PickerIntent = "change" | "accept" | "close"

/** A question with its own answers, such as a host to connect to. */
export type Prompt = {
  placeholder: string
  items: PickerItem[]
  /** An item for the typed text; null when the text is no answer. It is
   * listed after the items that match, or first when none do. */
  typed?: (text: string) => PickerItem | null
  /** List the typed item first always: the text is the answer, the items
   * are suggestions. */
  typedFirst?: boolean
}

const FILES_PLACEHOLDER = "Go to file. Type > for commands."

export class PickerModel {
  open = false
  readonly input = new LineInput()
  items: PickerItem[] = []
  selected = 0
  /** The question the picker asks; null for quick open and the palette. */
  prompt: Prompt | null = null

  show(text: string): void {
    this.open = true
    this.prompt = null
    this.input.set(text)
    this.setItems([])
  }

  /** Opens the picker on a question; `text` starts the input. */
  ask(prompt: Prompt, text = ""): void {
    this.open = true
    this.prompt = prompt
    this.input.set(text)
    this.setItems(this.promptItems())
  }

  placeholder(): string {
    return this.prompt?.placeholder ?? FILES_PLACEHOLDER
  }

  /** The prompt's items that match the input, best first, and the typed
   * item unless an item has the typed text as its label. */
  promptItems(): PickerItem[] {
    const prompt = this.prompt
    if (!prompt) return []
    const query = this.query()
    const matches = prompt.items.flatMap((item, order) => {
      const match = fuzzyMatch(query, item.label)
      return match ? [{ item: { ...item, labelMatches: match.indices }, order, score: match.score }] : []
    })
    matches.sort((a, b) => b.score - a.score || a.order - b.order)
    const typed = prompt.typed?.(query) ?? null
    const listed = matches.map((m) => m.item)
    if (!typed || prompt.items.some((i) => i.label === query)) return listed
    return prompt.typedFirst || listed.length === 0 ? [typed, ...listed] : [...listed, typed]
  }

  setItems(items: PickerItem[]): void {
    this.items = items
    this.selected = 0
  }

  /** A query that starts with `>` lists commands; any other lists files. */
  get mode(): "files" | "commands" | "prompt" {
    if (this.prompt) return "prompt"
    return this.input.text.startsWith(">") ? "commands" : "files"
  }

  query(): string {
    const text = this.input.text
    return (this.mode === "commands" ? text.slice(1) : text).trim()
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
      const empty = this.model.query() ? "No results" : ""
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
