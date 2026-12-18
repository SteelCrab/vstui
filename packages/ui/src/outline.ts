// The Outline view: the active editor's symbols as a tree, in the
// Explorer under the files. It follows the cursor, filters on type and
// sorts by position, name or kind, as VS Code's.

import type { SymbolItem } from "@vstui/protocol"
import { fuzzyMatch } from "./fuzzy"
import type { KeyInput } from "./keymap"
import { isPrintable } from "./keymap"
import { symbolPath, type SymbolNode } from "./symbols"
import { theme } from "./theme"

export type OutlineSort = "position" | "name" | "kind"

export type OutlineRow = {
  node: SymbolNode
  depth: number
  /** It has children (that pass the filter). */
  expandable: boolean
  expanded: boolean
  /** Chars of the name the filter matched. */
  matches: number[]
}

export type OutlineIntent =
  /** Go to the symbol of a row; `focus`: the editor takes the focus. */
  | { kind: "reveal"; row: number; focus: boolean }
  /** Escape with no filter: back to the editor. */
  | { kind: "leave" }

/** LSP's symbol kinds as VS Code draws them: a codicon (one cell in a Nerd
 * Font), else a letter, and the color group of its icon. */
const KINDS: Record<number, [string, string, "function" | "class" | "variable" | null]> = {
  1: ["", "F", null],
  2: ["", "M", null],
  3: ["", "N", null],
  4: ["", "P", null],
  5: ["", "C", "class"],
  6: ["", "m", "function"],
  7: ["", "p", null],
  8: ["", "f", "variable"],
  9: ["", "c", "function"],
  10: ["", "E", "class"],
  11: ["", "I", "variable"],
  12: ["", "ƒ", "function"],
  13: ["", "v", "variable"],
  14: ["", "K", null],
  15: ["", "s", null],
  16: ["", "#", null],
  17: ["", "b", null],
  18: ["", "a", null],
  19: ["", "o", null],
  20: ["", "k", null],
  21: ["", "∅", null],
  22: ["", "e", "variable"],
  23: ["", "S", null],
  24: ["", "!", "class"],
  25: ["", "±", null],
  26: ["", "T", null],
}

/** The icon of a symbol kind: a Nerd Font codicon, or a letter. */
export function symbolIcon(kind: number, nerd: boolean): string {
  const entry = KINDS[kind]
  if (!entry) return nerd ? "" : "?"
  return nerd ? entry[0] : entry[1]
}

/** The color of a symbol kind's icon, from the color theme. */
export function symbolIconColor(kind: number): string {
  switch (KINDS[kind]?.[2]) {
    case "function":
      return theme.symbolFunction
    case "class":
      return theme.symbolClass
    case "variable":
      return theme.symbolVariable
    default:
      return theme.fg
  }
}

/** Siblings in an order. By position: where the whole symbol starts. By
 * kind (VS Code's "Category"): the kind, then the name. */
export function sortSymbols(nodes: SymbolNode[], by: OutlineSort): SymbolNode[] {
  const name = (a: SymbolNode, b: SymbolNode) => a.item.name.localeCompare(b.item.name, undefined, { numeric: true, sensitivity: "base" })
  const position = (a: SymbolNode, b: SymbolNode) =>
    a.item.startLine - b.item.startLine || a.item.line - b.item.line || a.item.start - b.item.start
  const compare = by === "name" ? (a: SymbolNode, b: SymbolNode) => name(a, b) || position(a, b)
    : by === "kind" ? (a: SymbolNode, b: SymbolNode) => a.item.kind - b.item.kind || name(a, b) || position(a, b)
    : position
  return [...nodes].sort(compare)
}

export class OutlineModel {
  /** The buffer whose symbols these are. */
  bufferId: number | null = null
  roots: SymbolNode[] = []
  followCursor = true
  filterOnType = true
  sortBy: OutlineSort = "position"
  /** The text typed to filter by. */
  filter = ""
  /** The selected row. */
  selected = 0
  /** Keys of collapsed symbols. */
  private readonly collapsed = new Set<string>()
  /** The selected symbol, to keep it selected when the symbols change. */
  private selectedKey: string | null = null
  private cache: OutlineRow[] | null = null

  /** New symbols. The same buffer's keep what was collapsed and selected. */
  setSymbols(bufferId: number | null, roots: SymbolNode[]): void {
    if (bufferId !== this.bufferId) {
      this.collapsed.clear()
      this.selectedKey = null
      this.filter = ""
    }
    this.bufferId = bufferId
    this.roots = roots
    this.cache = null
    const at = this.selectedKey === null ? -1 : this.rows().findIndex((r) => r.node.key === this.selectedKey)
    this.selected = Math.max(0, at)
  }

  /** The rows shown: sorted, collapsed ones' children left out. With a
   * filter, the symbols that match and those holding them, all open. */
  rows(): OutlineRow[] {
    if (this.cache) return this.cache
    const out: OutlineRow[] = []
    const filtering = this.filter !== ""
    const walk = (nodes: SymbolNode[], depth: number): boolean => {
      let any = false
      for (const node of sortSymbols(nodes, this.sortBy)) {
        const match = filtering ? fuzzyMatch(this.filter, node.item.name) : null
        const row: OutlineRow = { node, depth, expandable: node.children.length > 0, expanded: false, matches: match?.indices ?? [] }
        const at = out.length
        out.push(row)
        if (filtering) {
          const inner = walk(node.children, depth + 1)
          row.expandable = inner
          row.expanded = inner
          if (!match && !inner) {
            out.length = at
            continue
          }
          any = true
          continue
        }
        any = true
        row.expanded = row.expandable && !this.collapsed.has(node.key)
        if (row.expanded) walk(node.children, depth + 1)
      }
      return any
    }
    walk(this.roots, 0)
    this.cache = out
    return out
  }

  private changed(): void {
    this.cache = null
    const rows = this.rows()
    this.selected = Math.max(0, Math.min(this.selected, rows.length - 1))
    this.selectedKey = rows[this.selected]?.node.key ?? null
  }

  select(row: number): void {
    const rows = this.rows()
    this.selected = Math.max(0, Math.min(row, rows.length - 1))
    this.selectedKey = rows[this.selected]?.node.key ?? null
  }

  /** The symbol of the selected row. */
  current(): SymbolItem | null {
    return this.rows()[this.selected]?.node.item ?? null
  }

  setSort(by: OutlineSort): void {
    this.sortBy = by
    this.cache = null
    const at = this.rows().findIndex((r) => r.node.key === this.selectedKey)
    this.selected = Math.max(0, at)
  }

  /** VS Code's Collapse All. */
  collapseAll(): void {
    const all = (nodes: SymbolNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) this.collapsed.add(n.key)
        all(n.children)
      }
    }
    all(this.roots)
    // The selection moves to the top symbol that holds it.
    let node = this.rows()[this.selected]?.node ?? null
    while (node?.parent) node = node.parent
    this.cache = null
    this.selected = Math.max(0, node ? this.rows().findIndex((r) => r.node === node) : 0)
    this.selectedKey = this.rows()[this.selected]?.node.key ?? null
  }

  /** Whether every symbol with children is collapsed. */
  allCollapsed(): boolean {
    const any = (nodes: SymbolNode[]): boolean => nodes.some((n) => (n.children.length > 0 && !this.collapsed.has(n.key)) || any(n.children))
    return !any(this.roots)
  }

  /** Follow Cursor: opens the symbols that hold the cursor's line and
   * selects the innermost. */
  reveal(line: number): void {
    const path = symbolPath(this.roots, line)
    const last = path[path.length - 1]
    if (!last) return
    for (const node of path.slice(0, -1)) this.collapsed.delete(node.key)
    this.cache = null
    const at = this.rows().findIndex((r) => r.node === last)
    if (at >= 0) this.select(at)
  }

  private setFilter(filter: string): void {
    this.filter = filter
    this.cache = null
    const rows = this.rows()
    // The first match gets the selection, as VS Code's type filter moves the focus.
    const first = filter ? rows.findIndex((r) => r.matches.length > 0) : rows.findIndex((r) => r.node.key === this.selectedKey)
    this.selected = Math.max(0, first)
    this.selectedKey = rows[this.selected]?.node.key ?? null
  }

  /** A key for the focused outline. */
  key(k: KeyInput): OutlineIntent | null {
    const rows = this.rows()
    const row = rows[this.selected]
    switch (k.name) {
      case "down":
        this.select(this.selected + 1)
        return null
      case "up":
        this.select(this.selected - 1)
        return null
      case "pagedown":
        this.select(this.selected + 10)
        return null
      case "pageup":
        this.select(this.selected - 10)
        return null
      case "home":
        this.select(0)
        return null
      case "end":
        this.select(rows.length - 1)
        return null
      case "right":
        if (row?.expandable && !row.expanded) {
          this.collapsed.delete(row.node.key)
          this.changed()
        } else if (row?.expanded) this.select(this.selected + 1)
        return null
      case "left":
        if (row?.expanded && this.filter === "") {
          this.collapsed.add(row.node.key)
          this.changed()
        } else if (row?.node.parent) {
          const parent = rows.findIndex((r) => r.node === row.node.parent)
          if (parent >= 0) this.select(parent)
        }
        return null
      case "return":
      case "enter":
        return row ? { kind: "reveal", row: this.selected, focus: true } : null
      case "space":
        if (!this.filter) return row ? { kind: "reveal", row: this.selected, focus: false } : null
        break
      case "escape":
        if (this.filter) {
          this.setFilter("")
          return null
        }
        return { kind: "leave" }
      case "backspace":
        if (this.filter) this.setFilter([...this.filter].slice(0, -1).join(""))
        return null
    }
    if (!this.filterOnType || k.ctrl || k.meta || k.option) return null
    const text = k.name === "space" ? " " : k.sequence
    if (isPrintable(text) && [...text].length === 1) this.setFilter(this.filter + text)
    return null
  }
}
