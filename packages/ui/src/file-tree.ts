// Explorer tree state: which folders are open and which row is selected.

import type { DirEntry } from "@vstui/protocol"
import { dirname } from "node:path"

export type TreeRow = { entry: DirEntry; depth: number; expanded: boolean }

export class FileTree {
  selected = 0
  private readonly children = new Map<string, DirEntry[]>()
  private readonly expanded = new Set<string>()

  constructor(
    readonly root: string,
    private readonly list: (path: string) => Promise<DirEntry[]>,
  ) {}

  async load(): Promise<void> {
    this.children.set(this.root, await this.list(this.root))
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
  }

  /** Opens or closes the selected folder. Returns the selected file, if it is one. */
  async activate(): Promise<DirEntry | null> {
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

  /** Closes the selected folder, or selects the parent of the selected row. */
  collapse(): void {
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
