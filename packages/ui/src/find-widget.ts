// The find bar at the top right of the editor: its state, keys and drawing.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { FindQuery, FindStatus } from "@vstui/protocol"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { LineInput } from "./line-input"
import { color, theme } from "./theme"

/** What a key in the find bar asks the workbench to do. */
export type FindIntent = "search" | "next" | "previous" | "replace" | "replaceAll" | "selectAll" | "close"
export type FindField = "find" | "replace"
export type FindOption = "caseSensitive" | "regex" | "wholeWord"

export class FindModel {
  open = false
  replaceMode = false
  field: FindField = "find"
  readonly find = new LineInput()
  readonly replace = new LineInput()
  caseSensitive = false
  regex = false
  wholeWord = false

  /** Opens the bar. Replace mode starts in the replace field once there is a query. */
  show(replaceMode: boolean): void {
    this.open = true
    this.replaceMode = replaceMode
    this.field = replaceMode && this.find.text ? "replace" : "find"
  }

  query(): FindQuery {
    return { text: this.find.text, regex: this.regex, caseSensitive: this.caseSensitive, wholeWord: this.wholeWord }
  }

  toggle(option: FindOption): void {
    this[option] = !this[option]
  }

  key(k: KeyInput): FindIntent | null {
    const alt = k.meta || k.option
    switch (k.name) {
      case "escape":
        return "close"
      case "return":
      case "enter":
        if (alt) return this.replaceMode && (k.ctrl || this.field === "replace") ? "replaceAll" : "selectAll"
        if (this.field === "replace") return "replace"
        return k.shift ? "previous" : "next"
      case "up":
        return "previous"
      case "down":
        return "next"
      case "tab":
        if (this.replaceMode) this.field = this.field === "find" ? "replace" : "find"
        return null
    }
    if (alt && !k.ctrl) {
      const option = ({ c: "caseSensitive", r: "regex", w: "wholeWord" } as const)[k.name as "c" | "r" | "w"]
      if (option) {
        this.toggle(option)
        return "search"
      }
    }
    const input = this.field === "find" ? this.find : this.replace
    const before = input.text
    input.key(k)
    return this.field === "find" && input.text !== before ? "search" : null
  }
}

export const FIND_WIDTH = 56

const TOGGLES: { option: FindOption; label: string }[] = [
  { option: "caseSensitive", label: "Aa" },
  { option: "regex", label: ".*" },
  { option: "wholeWord", label: "ab" },
]

export type FindEvents = {
  toggle: (option: FindOption) => void
  focus: (field: FindField) => void
}

export class FindWidget extends Renderable {
  status: FindStatus | null = null
  hasFocus = false
  private hits: { start: number; end: number; option: FindOption }[] = []

  constructor(
    ctx: RenderContext,
    private readonly model: FindModel,
    events: FindEvents,
  ) {
    super(ctx, { position: "absolute", top: 1, right: 1, width: FIND_WIDTH, height: 1, zIndex: 10, visible: false })
    this.onMouseDown = (e) => {
      const x = e.x - this.x
      const hit = e.y === this.y ? this.hits.find((h) => h.start <= x && x < h.end) : undefined
      if (hit) events.toggle(hit.option)
      else events.focus(e.y === this.y ? "find" : "replace")
    }
  }

  /** Cells of each input field. */
  private fieldWidth(): number {
    return Math.max(8, this.width - 24)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.widget)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x, this.y, 1, this.height, color(theme.accent))
    const fieldWidth = this.fieldWidth()
    this.drawField(buf, this.y, this.model.find, "find", fieldWidth)

    this.hits = []
    let x = 2 + fieldWidth + 1
    for (const { option, label } of TOGGLES) {
      const on = this.model[option]
      buf.drawText(label, this.x + x, this.y, color(on ? theme.bright : theme.dim), color(on ? theme.toggleOn : theme.widget))
      this.hits.push({ start: x, end: x + width(label), option })
      x += width(label) + 1
    }
    const error = this.status?.error
    text(buf, this.x + x + 1, this.y, this.statusText(), this.width - x - 2, color(error ? theme.error : theme.fg), bg)

    let row = 1
    if (this.model.replaceMode) {
      this.drawField(buf, this.y + row, this.model.replace, "replace", fieldWidth)
      const hint = `${t("↵ one")}  ${t("Alt+↵ all")}`
      text(buf, this.x + 2 + fieldWidth + 1, this.y + row, hint, this.width - fieldWidth - 4, color(theme.dim), bg)
      row++
    }
    if (error) text(buf, this.x + 2, this.y + row, error, this.width - 3, color(theme.error), bg)
  }

  /** Rows the bar needs: the find row, the replace row and an error row. */
  rows(): number {
    return 1 + (this.model.replaceMode ? 1 : 0) + (this.status?.error ? 1 : 0)
  }

  private drawField(buf: OptimizedBuffer, y: number, input: LineInput, field: FindField, w: number): void {
    const focused = this.hasFocus && this.model.field === field
    const fieldBg = color(focused ? theme.inputFocused : theme.input)
    fill(buf, this.x + 2, y, w, 1, fieldBg)
    const view = input.view(w - 1)
    if (view.text) buf.drawText(view.text, this.x + 2, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 2, y, field === "find" ? t("Find") : t("Replace"), w, color(theme.faint), fieldBg)
    if (focused) this._ctx.setCursorPosition(this.x + 2 + view.cursor + 1, y + 1, true)
  }

  private statusText(): string {
    const s = this.status
    if (s?.error) return t("Bad regex")
    if (!this.model.find.text || !s) return ""
    if (s.matchCount === 0) return t("No results")
    return t("{0} of {1}", s.current ?? "?", s.matchCount)
  }
}
