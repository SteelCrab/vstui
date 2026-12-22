// The picker for quick open, the command palette, the symbols of the
// editor (`@`) and lists such as references: a query line over a list.

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { FileMatch, SymbolItem } from "@vstui/protocol"
import { accountDetail, accountGlyph, type AccountRow } from "./account-picker"
import { fill, text, width } from "./draw"
import type { QuickPickItemData } from "./extensions/protocol"
import { fuzzyMatch } from "./fuzzy"
import type { AgentProvider } from "./agent-providers"
import { t } from "./l10n"
import type { KeyInput } from "./keymap"
import { LineInput } from "./line-input"
import { agentGlyphs, drawPickerCard } from "./picker-card"
import type { ThemeSwatch } from "./theme-swatch"
import { color, currentTheme, theme } from "./theme"
import { WorkspaceGraphic } from "./workspace-graphic"

export type PickerItem = {
  /** What accepting the item means: a relative path, a command title, or
   * an index into a list. */
  id: string
  label: string
  /** Char indices of `label` that the query matched. */
  labelMatches: number[]
  detail?: string
  detailMatches?: number[]
  agentIcon?: AgentProvider | "accounts" | "terminal"
  account?: AccountRow
  projectMark?: { icon: string; color: string }
  projectLabel?: string
  projectColumns?: number
  swatch?: ThemeSwatch
  fontPreview?: { family?: string; scale?: number }
  rename?: () => void
  /** Search the whole question while keeping the rendered row and image cache small. */
  historyText?: () => string
  keys?: string
  /** The label of the group the item starts, at the end of its row, as
   * VS Code's separators in the palette: "recently used". */
  group?: string
}

export type PickerIntent = "change" | "accept" | "close"

/** A picker an extension asked for: a list to choose from, or a line to type. */
export type CustomPick =
  | { kind: "choices"; title: string | null; placeholder: string | null; items: QuickPickItemData[]; many: boolean; checked: Set<number> }
  | { kind: "input"; title: string | null; prompt: string | null; placeholder: string | null; password: boolean; message: string | null }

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
  /** The id of the item selected at first. */
  selected?: string
  /** The query matches the detail too, after the label. */
  searchDetail?: boolean
}

export class PickerModel {
  open = false
  readonly input = new LineInput()
  compareWith: string | null = null
  items: PickerItem[] = []
  selected = 0
  gridColumns = 0
  /** A list given to pick from, which the picker filters itself. */
  private list: { placeholder: string; items: PickerItem[]; header: boolean } | null = null
  /** Set while an extension's picker shows. */
  custom: CustomPick | null = null
  /** The question the picker asks; null for quick open and the palette. */
  prompt: Prompt | null = null

  show(text: string): void {
    this.open = true
    this.compareWith = null
    this.list = null
    this.custom = null
    this.prompt = null
    this.input.set(text)
    this.setItems([])
  }

  /** Shows `items` to pick from, such as the references of a symbol. */
  showList(placeholder: string, items: PickerItem[], header = false): void {
    this.show("")
    this.list = { placeholder, items, header }
    this.setItems(items)
  }

  get headerMenu(): boolean {
    return this.list?.header === true
  }

  /** Keep the menu layout while the search narrows to zero matches. */
  get agentMenu(): boolean {
    return this.list?.items[0]?.agentIcon !== undefined
  }

  get fontMenu(): boolean {
    return this.list?.items[0]?.fontPreview !== undefined
  }

  get accountMenu(): boolean {
    return this.list?.items[0]?.account !== undefined
  }

  get historyMenu(): boolean {
    return this.list?.items[0]?.historyText !== undefined
  }

  /** The given list, filtered by the query. */
  filterList(): PickerItem[] {
    if (this.historyMenu && this.query()) {
      const query = this.query().toLocaleLowerCase()
      return this.list!.items.filter(item => item.label.toLocaleLowerCase().includes(query)
        || item.historyText?.().toLocaleLowerCase().includes(query))
    }
    return filterItems(this.query(), this.list?.items ?? [])
  }

  /** Shows an extension's list (`window.showQuickPick`, message buttons). */
  showChoices(request: { title: string | null; placeholder: string | null; items: QuickPickItemData[]; canPickMany: boolean }): void {
    this.show("")
    const checked = new Set(request.items.flatMap((item, i) => (request.canPickMany && item.picked ? [i] : [])))
    this.custom = { kind: "choices", title: request.title, placeholder: request.placeholder, items: request.items, many: request.canPickMany, checked }
    this.filterChoices()
  }

  /** Shows an extension's input line (`window.showInputBox`). */
  showInput(request: { title: string | null; prompt: string | null; placeholder: string | null; value: string; password: boolean; message: string | null }): void {
    this.show(request.value)
    this.custom = { kind: "input", title: request.title, prompt: request.prompt, placeholder: request.placeholder, password: request.password, message: request.message }
    const note = request.message ?? request.prompt ?? t("Press Enter to confirm or Escape to cancel.")
    this.setItems([{ id: "", label: note, labelMatches: [] }])
  }

  /** Lists the choices that match the query; separators show only without one. */
  filterChoices(): void {
    const custom = this.custom
    if (custom?.kind !== "choices") return
    const query = this.input.text.trim()
    const box = (i: number) => (custom.many ? (custom.checked.has(i) ? "☑ " : "☐ ") : "")
    const shift = custom.many ? 2 : 0
    const selected = this.current()?.id
    this.items = custom.items.flatMap((item, i) => {
      if (item.separator) return []
      const match = fuzzyMatch(query, item.label)
      if (!match) return []
      const detail = [item.description, item.detail].filter(Boolean).join("  ")
      return [{ id: String(i), label: box(i) + item.label, labelMatches: match.indices.map((m) => m + shift), detail }]
    })
    const keep = this.items.findIndex((i) => i.id === selected)
    this.selected = keep >= 0 ? keep : 0
  }

  /** What accepting gives the extension: the chosen indexes, or the typed text. */
  answer(): number[] | string | null {
    const custom = this.custom
    if (!custom) return null
    if (custom.kind === "input") return this.input.text
    if (custom.many) {
      if (custom.checked.size > 0) return [...custom.checked].sort((a, b) => a - b)
      const item = this.current()
      return item ? [Number(item.id)] : []
    }
    const item = this.current()
    return item ? [Number(item.id)] : null
  }

  /** The query as drawn: a password as dots. */
  shownText(): string {
    return this.custom?.kind === "input" && this.custom.password ? "•".repeat([...this.input.text].length) : this.input.text
  }

  /** Opens the picker on a question; `text` starts the input. */
  ask(prompt: Prompt, text = ""): void {
    this.open = true
    this.list = null
    this.custom = null
    this.prompt = prompt
    this.input.set(text)
    this.setItems(this.promptItems())
    const first = this.items.findIndex((i) => i.id === prompt.selected)
    if (first >= 0) this.selected = first
  }

  placeholder(): string {
    if (this.compareWith) return t("Select a file to compare")
    if (this.prompt) return this.prompt.placeholder
    if (this.list) return this.list.placeholder
    if (this.mode === "workspaceSymbols") return t("Go to Symbol in Workspace...")
    return this.mode === "symbols" ? t("Go to symbol in editor.") : t("Go to file. Type > for commands, @ for symbols.")
  }

  /** The prompt's items that match the input, best first, and the typed
   * item unless an item has the typed text as its label. */
  promptItems(): PickerItem[] {
    const prompt = this.prompt
    if (!prompt) return []
    const query = this.query()
    // With `searchDetail` the keys count too: `ctrl+p` finds Ctrl+P first.
    const keyQuery = query.trim().toLowerCase().replace(/\s+/g, " ")
    const keyRank = (item: PickerItem): number | null => {
      const keys = prompt.searchDetail && keyQuery ? item.keys?.toLowerCase() : undefined
      if (keys === keyQuery) return 0
      return keys?.includes(keyQuery) ? 2 : null
    }
    // Lower ranks first: the exact key, the label, part of a key, the detail.
    const matches = prompt.items.flatMap((item, order) => {
      const byKey = keyRank(item)
      if (byKey === 0) return [{ item: { ...item, labelMatches: [] }, order, score: 0, rank: 0 }]
      const match = fuzzyMatch(query, item.label)
      if (match) return [{ item: { ...item, labelMatches: match.indices }, order, score: match.score, rank: 1 }]
      if (byKey !== null) return [{ item: { ...item, labelMatches: [] }, order, score: 0, rank: byKey }]
      const detail = prompt.searchDetail && item.detail ? fuzzyMatch(query, item.detail) : null
      return detail ? [{ item: { ...item, labelMatches: [], detailMatches: detail.indices }, order, score: detail.score, rank: 3 }] : []
    })
    matches.sort((a, b) => a.rank - b.rank || b.score - a.score || a.order - b.order)
    const typed = prompt.typed?.(query) ?? null
    const listed = matches.map((m) => m.item)
    if (!typed || prompt.items.some((i) => i.label === query)) return listed
    return prompt.typedFirst || listed.length === 0 ? [typed, ...listed] : [...listed, typed]
  }

  setItems(items: PickerItem[]): void {
    this.items = items
    this.selected = 0
  }

  /** A query that starts with `>` lists commands, `@` the symbols of the
   * editor; any other lists files. */
  get mode(): "files" | "commands" | "symbols" | "workspaceSymbols" | "list" | "prompt" | "custom" {
    if (this.compareWith) return "files"
    if (this.custom) return "custom"
    if (this.prompt) return "prompt"
    if (this.list) return "list"
    const text = this.input.text
    return text.startsWith(">") ? "commands" : text.startsWith("@") ? "symbols" : text.startsWith("#") ? "workspaceSymbols" : "files"
  }

  query(): string {
    const text = this.input.text
    if (this.custom) return text.trim()
    return (this.mode === "commands" || this.mode === "symbols" || this.mode === "workspaceSymbols" ? text.slice(1) : text).trim()
  }

  current(): PickerItem | undefined {
    return this.items[this.selected]
  }

  key(k: KeyInput): PickerIntent | null {
    if (this.gridColumns && this.selected >= 2) {
      if (k.name === "left") return this.move(-1)
      if (k.name === "right") return this.move(1)
      if (k.name === "up") {
        this.selected = Math.max(1, this.selected - this.gridColumns)
        return null
      }
      if (k.name === "down") {
        this.selected = this.selected + this.gridColumns < this.items.length ? this.selected + this.gridColumns : 0
        return null
      }
    }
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
      case "space": {
        const custom = this.custom
        const item = this.current()
        if (custom?.kind !== "choices" || !custom.many || !item) break
        const i = Number(item.id)
        if (custom.checked.has(i)) custom.checked.delete(i)
        else custom.checked.add(i)
        this.filterChoices()
        return "change"
      }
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

/** The name of an LSP symbol kind, by its number, as VS Code's symbol picker shows it. */
function symbolKind(kind: number): string {
  switch (kind) {
    case 1:
      return t("file")
    case 2:
      return t("module")
    case 3:
      return t("namespace")
    case 4:
      return t("package")
    case 5:
      return t("class")
    case 6:
      return t("method")
    case 7:
      return t("property")
    case 8:
      return t("field")
    case 9:
      return t("constructor")
    case 10:
      return t("enum")
    case 11:
      return t("interface")
    case 12:
      return t("function")
    case 13:
      return t("variable")
    case 14:
      return t("constant")
    case 15:
      return t("string")
    case 16:
      return t("number")
    case 17:
      return t("boolean")
    case 18:
      return t("array")
    case 19:
      return t("object")
    case 20:
      return t("key")
    case 21:
      return t("null")
    case 22:
      return t("enum member")
    case 23:
      return t("struct")
    case 24:
      return t("event")
    case 25:
      return t("operator")
    case 26:
      return t("type parameter")
    default:
      return ""
  }
}

/** A symbol of the editor as a picker item; `index` names it. */
export function symbolItem(symbol: SymbolItem, index: number): PickerItem {
  const detail = [symbolKind(symbol.kind), symbol.detail?.replace(/\s+/g, " ") ?? "", String(symbol.line + 1)]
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
  private readonly graphic: WorkspaceGraphic
  private caretColumn = 0
  private scrollTop = 0
  private workspace = false
  private card = false
  private scrollable = false
  private capacity = PICKER_ROWS
  private pad = 0
  private step = 1
  private hover = -1

  private get palette() {
    return this.workspace ? currentTheme().workspace : {}
  }

  /** Graphics palettes share settings typography. Other editor pickers stay compact. */
  layoutFor(workspace: boolean, height: number, top = 1, width = this.width): void {
    this.workspace = workspace
    const graphic = this.graphic.supported && (workspace || this.model.mode === "commands")
    this.scrollable = graphic || workspace && (this.model.fontMenu || this.model.accountMenu || this.model.historyMenu)
    this.card = graphic || workspace && this.model.agentMenu
    if (this.card) {
      this.pad = height >= 14 ? 1 : 0
      this.step = this.model.agentMenu && height >= 18 ? 3 : height >= 14 ? 2 : 1
    } else {
      this.pad = workspace && height >= 22 ? 1 : 0
      this.step = workspace && height >= 31 ? 2 : 1
    }
    // Custom and Default occupy full rows above the icon or color grid.
    const columns = this.model.items[2]?.projectColumns
    const available = height - top - this.firstRow() - this.pad
    this.model.gridColumns = 0
    if (graphic && columns && !this.model.input.text && width >= 48) {
      const rows = 2 + Math.ceil((this.model.items.length - 2) / columns)
      if (available >= rows * 2) {
        this.model.gridColumns = columns
        this.step = available >= rows * 3 ? 3 : 2
        this.capacity = this.model.items.length
        this.scrollTop = 0
        return
      }
    }
    const room = Math.floor(available / this.step)
    this.capacity = this.scrollable ? Math.max(1, Math.min(PICKER_ROWS, room)) : PICKER_ROWS
    if (!this.visible) this.hover = -1
  }

  private firstRow(): number {
    return this.titleRows() + 1 + 2 * this.pad
  }

  /** Presses before this time (of `performance.now()`) pick nothing: the
   * second press of a double click whose first press opened the picker. */
  ignorePressesUntil = 0

  constructor(
    ctx: RenderContext,
    private readonly model: PickerModel,
    events: { accept: (index: number) => void },
    images = false,
  ) {
    super(ctx, { position: "absolute", top: 1, left: 0, width: PICKER_WIDTH, height: 2, zIndex: 20, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const rowAt = (x: number, y: number) => {
      if (this.card && (x < this.x + this.pad || x >= this.x + this.width - this.pad)) return -1
      const row = Math.floor((y - this.y - this.firstRow()) / this.step)
      const columns = this.model.gridColumns
      if (columns && row >= 2) {
        const column = Math.floor((x - this.x - this.pad) * columns / (this.width - 2 * this.pad))
        const index = 2 + (row - 2) * columns + column
        return index < this.model.items.length ? index : -1
      }
      return row >= 0 && row < this.capacity && this.scrollTop + row < this.model.items.length ? row : -1
    }
    this.onMouseDown = (e) => {
      if (this.model.custom?.kind === "input" || performance.now() < this.ignorePressesUntil) return
      const row = rowAt(e.x, e.y)
      if (row < 0) return
      const index = this.scrollTop + row
      const item = this.model.items[index]
      if (item?.rename && (e.button === 2 || (e.button === 0 && this.width >= 18 && e.x >= this.x + this.width - 6))) {
        e.stopPropagation()
        return item.rename()
      }
      if (e.button === 0) events.accept(index)
    }
    this.onMouseMove = e => {
      if (!this.workspace && !this.card) return
      const row = rowAt(e.x, e.y)
      if (row === this.hover) return
      this.hover = row
      this.requestRender()
    }
    this.onMouseOut = () => {
      if (this.hover < 0) return
      this.hover = -1
      this.requestRender()
    }
    this.onMouseScroll = e => {
      if (!this.scrollable || this.model.items.length <= this.capacity) return
      const direction = e.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      const last = this.model.items.length - this.capacity
      this.scrollTop = Math.min(last, Math.max(0, this.scrollTop + (direction === "up" ? -1 : 1)))
      this.model.selected = Math.max(this.scrollTop, Math.min(this.model.selected, this.scrollTop + this.capacity - 1))
      this.requestRender()
    }
  }

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  /** Rows the picker needs: a title, the query line and at least one list row. */
  rows(): number {
    const count = this.model.gridColumns ? 2 + Math.ceil((this.model.items.length - 2) / this.model.gridColumns)
      : Math.max(1, Math.min(this.capacity, this.model.items.length))
    if (this.card) return this.firstRow() + count * this.step + this.pad
    return this.firstRow() + (count - 1) * this.step + 1 + this.pad
  }

  private titleRows(): number {
    return this.model.custom?.title ? 1 : 0
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const palette = this.palette
    const bg = color(palette["composer.background"] ?? theme.widget)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const first = this.firstRow()
    const { items, selected } = this.model
    const visible = this.model.gridColumns ? items.length : Math.max(1, Math.ceil((this.height - this.pad - first) / this.step))
    if (this.card || this.scrollable) this.scrollTop = Math.min(this.scrollTop, Math.max(0, items.length - visible))
    if (selected < this.scrollTop) this.scrollTop = selected
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    const native = !!(this.model.prompt || this.model.custom) && !this.model.input.empty
    if (this.card && this.graphic.supported && this.step >= 2 && this.width >= (this.model.headerMenu ? 26 : 34)
      && (items.length || !native && !this.model.input.empty)) {
      const editing = !this.model.input.empty && !(this.model.mode === "commands" && this.model.input.text === ">")
      // Keep the palette's mode marker out of the query until the user edits or selects it.
      const input = this.model.input
      const skip = this.model.mode === "commands" && (input.selection()?.start ?? input.cursor) > 0 ? 1 : 0
      const query = editing && !native ? input.view(this.width * 2, skip) : undefined
      const layout = { first, visible, step: this.step, hover: this.hover, scrollTop: this.scrollTop, native, query,
        caret: (column: number) => { this.caretColumn = column } }
      if (drawPickerCard(this.graphic, this, this.model, layout)) {
        // Passwords and free-form prompts keep their original terminal editor.
        if (native) this.drawQuery(buf, this.y + this.pad)
        else if (query) this._ctx.setCursorPosition(this.x + this.caretColumn + 1, this.y + this.pad + 1, false)
        else this._ctx.setCursorPosition(0, 0, false)
        return
      }
    }
    this.graphic.hide()
    const title = this.model.custom?.title
    if (title) text(buf, this.x + 2, this.y + this.pad, title, this.width - 3, color(palette["composer.foreground"] ?? theme.bright), bg)
    this.drawQuery(buf, this.y + this.pad + this.titleRows())
    if (items.length === 0) {
      const empty = this.model.query() ? t("No results") : ""
      text(buf, this.x + 2, this.y + first, empty, this.width - 3, color(theme.faint), bg)
      return
    }
    const note = this.model.custom?.kind === "input"
    for (let row = 0; row < visible; row++) {
      const index = this.scrollTop + row
      const item = items[index]
      if (!item) break
      const y = this.y + first + row * this.step
      if (note) text(buf, this.x + 2, y, item.label, this.width - 3, color(this.model.custom?.kind === "input" && this.model.custom.message ? theme.error : theme.dim), bg)
      else this.drawItem(buf, y, item, index === selected, this.hover === row)
    }
  }

  private drawQuery(buf: OptimizedBuffer, y: number): void {
    const fieldBg = color(this.palette["chat.background"] ?? theme.inputFocused)
    const w = this.width - 2
    fill(buf, this.x + 1, y, w, 1, fieldBg)
    const custom = this.model.custom
    const view = this.model.input.view(w - 2)
    const shown = custom?.kind === "input" && custom.password ? "•".repeat([...view.text].length) : view.text
    const account = this.model.items[0]?.account
    const prefix = account?.kind === "action" ? accountGlyph(account) + "  " : ""
    const placeholder = custom ? (custom.placeholder ?? "") : prefix + this.model.placeholder()
    if (shown) buf.drawText(shown, this.x + 2, y, color(this.palette["chat.foreground"] ?? theme.bright), fieldBg)
    else text(buf, this.x + 2, y, placeholder, w - 2, color(this.palette["composer.placeholder"] ?? theme.faint), fieldBg)
    // The selected text, such as the palette's last input (preserveInput).
    const sel = view.selection
    if (shown && sel) {
      let cell = 0
      for (const ch of shown) {
        if (cell >= sel.start && cell < sel.end) buf.drawText(ch, this.x + 2 + cell, y, color(theme.selectionFg || theme.bright), color(theme.selection))
        cell += width(ch)
      }
    }
    this._ctx.setCursorPosition(this.x + 2 + view.cursor + 1, y + 1, true)
  }

  private drawItem(buf: OptimizedBuffer, y: number, item: PickerItem, selected: boolean, hovered: boolean): void {
    const p = this.palette
    const bg = color(selected ? p["chat.userBackground"] ?? theme.treeSelectedFocused
      : hovered ? p["sidebar.hoverBackground"] ?? theme.treeSelected : p["composer.background"] ?? theme.widget)
    const fg = color(selected ? p["chat.userForeground"] ?? theme.listSelectionFg : p["composer.foreground"] ?? theme.bright)
    const dim = color(p["composer.placeholder"] ?? theme.dim)
    const accent = color(p.accent ?? theme.accent)
    if (item.agentIcon && this.workspace) {
      fill(buf, this.x + this.pad, y, this.width - 2 * this.pad, this.step, bg)
      const center = y + Math.floor(this.step / 2)
      const start = this.width >= 18 ? 5 : 2
      if (start === 5) text(buf, this.x + 1, center, agentGlyphs[item.agentIcon], 2, selected || hovered ? accent : fg, bg)
      let room = this.width - start - 2
      const detail = item.detail ?? (item.agentIcon === "accounts" ? "›" : "")
      const detailWidth = width(detail)
      if (detail && width(item.label) + detailWidth + 2 <= room) {
        room -= detailWidth + 2
        text(buf, this.x + this.width - detailWidth - 2, center, detail, detailWidth, selected ? fg : dim, bg)
      }
      matched(buf, this.x + start, center, item.label, item.labelMatches, room, fg, bg, accent)
      return
    }
    fill(buf, this.x + this.pad, y, this.width - 2 * this.pad, 1, bg)
    if (item.swatch && this.width >= 24) {
      matched(buf, this.x + 2, y, item.label, item.labelMatches, this.width - 16, fg, bg, accent)
      item.swatch.colors.forEach((ink, i) => {
        buf.drawText("██", this.x + this.width - 13 + 3 * i, y, color(ink), bg)
      })
      return
    }
    const badge = item.account && item.account.kind !== "action" && this.width >= 12 ? accountGlyph(item.account) : ""
    const mark = item.projectMark
    const projectIcon = mark && this.width >= 16 ? mark.icon || "◇" : ""
    const lead = badge ? 3 : projectIcon ? width(projectIcon) + 2 : 0
    if (mark && projectIcon) text(buf, this.x + 2, y, projectIcon, lead, color(mark.color), bg)
    if (badge) text(buf, this.x + 1, y, badge, 2, selected ? fg : accent, bg)
    // Hide trailing metadata before it could overwrite the label.
    const group = item.group && width(item.group) + 8 <= this.width ? item.group : ""
    const keys = item.rename && this.width >= 18 ? "✎" :
      item.keys && width(item.keys) + width(group) + 10 + lead <= this.width ? item.keys : ""
    const groupWidth = group ? width(group) + 2 : 0
    const keysWidth = keys ? width(keys) + 2 : 0
    const room = this.width - 3 - keysWidth - groupWidth
    let x = this.x + 2 + lead
    const label = projectIcon ? item.projectLabel ?? item.label : item.label
    x += matched(buf, x, y, label, label === item.label ? item.labelMatches : [], room - lead, fg, bg, accent)
    const detail = accountDetail(item)
    if (detail) matched(buf, x + 1, y, detail, item.detailMatches ?? [], this.x + 2 + room - x - 1, item.account?.cli?.update ? accent : dim, bg, accent)
    if (keys) buf.drawText(keys, this.x + this.width - groupWidth - keysWidth, y, dim, bg)
    if (group) buf.drawText(group, this.x + this.width - groupWidth, y, selected ? fg : accent, bg)
  }
}

/** Draws text with the matched chars in the accent color. Returns the cells used. */
function matched(buf: OptimizedBuffer, x: number, y: number, s: string, matches: number[], max: number, fg: RGBA, bg: RGBA, accent: RGBA): number {
  const hit = new Set(matches)
  let used = 0
  let i = 0
  for (const ch of s) {
    const w = width(ch)
    if (used + w > max) break
    buf.drawText(ch, x + used, y, hit.has(i) ? accent : fg, bg, hit.has(i) ? 1 : 0)
    used += w
    i++
  }
  return used
}
