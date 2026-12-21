// Explorer tree state: which folders are open and which row is selected.

import type { DirEntry } from "@vstui/protocol"
import { dirname } from "node:path"

export type TreeRow = { entry: DirEntry; depth: number; expanded: boolean }

/** Keys typed within this time add to one name; after it, a new name starts. */
export const TYPE_AHEAD_MS = 1000

export class FileTree {
  selected = 0
  /** Whether the root folder was listed: before that the tree is not empty, only unknown. */
  loaded = false
  private readonly children = new Map<string, DirEntry[]>()
  private readonly expanded = new Set<string>()
  private typed = { text: "", at: -Infinity }

  constructor(
    readonly root: string,
    private readonly list: (path: string) => Promise<DirEntry[]>,
  ) {}

  async load(): Promise<void> {
    this.children.set(this.root, await this.list(this.root))
    this.loaded = true
  }

  /** Visible rows, depth first. */
  rows(): TreeRow[] {
    const out: TreeRow[] = []
    const walk = (path: string, depth: number) => {
      for (const entry of this.children.get(path) ?? []) {
        const expanded = entry.isDir && this.expanded.has(entry.path)
        out.push({ entry, depth, expanded })
        if (expanded) walk(entry.path, depth + 1)
      }
    }
    walk(this.root, 0)
    return out
  }

  move(delta: number): void {
    this.select(this.selected + delta)
  }

  select(index: number): void {
    const last = this.rows().length - 1
    this.selected = Math.max(0, Math.min(last, index))
    this.stopTyping()
  }

  /** Opens or closes the selected folder. Returns the selected file, if it is one. */
  async activate(): Promise<DirEntry | null> {
    this.stopTyping()
    const row = this.rows()[this.selected]
    if (!row) return null
    if (!row.entry.isDir) return row.entry
    const path = row.entry.path
    if (this.expanded.has(path)) {
      this.expanded.delete(path)
      return null
    }
    if (!this.children.has(path)) this.children.set(path, await this.list(path))
    this.expanded.add(path)
    return null
  }

  /**
   * Lists again each loaded folder that is a changed path, holds one, or is
   * inside a changed folder. A folder that can no longer be listed is
   * forgotten. The selected entry stays selected if it still exists.
   */
  async refresh(paths: string[]): Promise<void> {
    const selectedPath = this.rows()[this.selected]?.entry.path
    const affected = [...this.children.keys()].filter((folder) =>
      paths.some((p) => folder === p || folder === dirname(p) || folder.startsWith(`${p}/`)),
    )
    for (const folder of affected) {
      try {
        this.children.set(folder, await this.list(folder))
      } catch {
        this.children.delete(folder)
        this.expanded.delete(folder)
      }
    }
    const index = this.rows().findIndex((r) => r.entry.path === selectedPath)
    this.select(index >= 0 ? index : this.selected)
  }

  /** Whether a shown folder is open, so Collapse All has something to do. */
  canCollapse(): boolean {
    return this.rows().some((r) => r.expanded)
  }

  /** Closes every folder. The top-level row that held the selection is selected. */
  collapseAll(): void {
    const rows = this.rows()
    let top = Math.min(this.selected, rows.length - 1)
    while (top > 0 && rows[top]!.depth > 0) top--
    const path = rows[top]?.entry.path
    this.expanded.clear()
    this.select(Math.max(0, this.rows().findIndex((r) => r.entry.path === path)))
  }

  /**
   * Type-ahead: selects the next shown row whose name starts with the keys
   * typed in the last second, ignoring case. The same key again goes on to
   * the next row starting with it. Returns whether a row matched.
   */
  type(key: string, now = Date.now()): boolean {
    const text = now - this.typed.at > TYPE_AHEAD_MS ? key : this.typed.text + key
    this.typed = { text, at: now }
    const repeat = [...text].every((c) => c === key)
    return this.seek(repeat ? key : text, repeat)
  }

  /** Any other key ends a typed name: the next key starts a new one. */
  private stopTyping(): void {
    this.typed = { text: "", at: -Infinity }
  }

  private seek(prefix: string, skipSelected: boolean): boolean {
    const rows = this.rows()
    const want = prefix.toLocaleLowerCase()
    const from = this.selected + (skipSelected ? 1 : 0)
    for (let i = 0; i < rows.length; i++) {
      const index = (from + i) % rows.length
      if (!rows[index]!.entry.name.toLocaleLowerCase().startsWith(want)) continue
      this.selected = index
      return true
    }
    return false
  }

  /** Closes the selected folder, or selects the parent of the selected row. */
  collapse(): void {
    this.stopTyping()
    const rows = this.rows()
    const row = rows[this.selected]
    if (!row) return
    if (row.expanded) {
      this.expanded.delete(row.entry.path)
      return
    }
    for (let i = this.selected - 1; i >= 0; i--) {
      if (rows[i]!.depth < row.depth) {
        this.selected = i
        return
      }
    }
  }
}
