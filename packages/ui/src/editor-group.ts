// An editor group: its tabs in tab bar order and the active one. A tab is
// a buffer, a file comparison or a Markdown preview. The window has one group for its
// editors, and a second at the side for previews (Markdown: Open Preview
// to the Side); a general split editor can make more of the same.

import type { DiffTab } from "./diff-editor"
import type { MarkdownPreview } from "./markdown-preview"

export type GroupEntry = { kind: "diff"; tab: DiffTab } | { kind: "buffer"; bufferId: number } | { kind: "preview"; preview: MarkdownPreview }

export class EditorGroup {
  entries: GroupEntry[] = []
  /** The index of the active tab; -1 when the group is empty. */
  active = -1

  current(): GroupEntry | undefined {
    return this.entries[this.active]
  }

  /** The active tab's buffer; null when the active tab is no buffer. */
  bufferId(): number | null {
    const e = this.current()
    return e?.kind === "buffer" ? e.bufferId : null
  }

  /** The active tab's preview; null when the active tab is no preview. */
  preview(): MarkdownPreview | null {
    const e = this.current()
    return e?.kind === "preview" ? e.preview : null
  }

  diff(): DiffTab | null {
    const e = this.current()
    return e?.kind === "diff" ? e.tab : null
  }

  showDiff(tab: DiffTab): void {
    const s = tab.source
    const i = this.entries.findIndex(e => {
      if (e.kind !== "diff" || e.tab.target !== tab.target) return false
      const old = e.tab.source
      if (s.kind === "files") return old.kind === "files" && old.original === s.original
      if (s.kind === "git") return old.kind === "git" && old.staged === s.staged
      return old.kind === "saved"
    })
    if (i >= 0) {
      this.active = i
      this.entries[i] = { kind: "diff", tab }
    } else {
      this.entries.splice(++this.active, 0, { kind: "diff", tab })
    }
  }

  previews(): MarkdownPreview[] {
    return this.entries.flatMap((e) => (e.kind === "preview" ? [e.preview] : []))
  }

  findBuffer(id: number): number {
    return this.entries.findIndex((e) => e.kind === "buffer" && e.bufferId === id)
  }

  findPreview(p: MarkdownPreview): number {
    return this.entries.findIndex((e) => e.kind === "preview" && e.preview === p)
  }

  /** Activates a buffer's tab; a buffer without one gets it at the end. */
  showBuffer(id: number): void {
    const i = this.findBuffer(id)
    if (i >= 0) {
      this.active = i
      return
    }
    this.entries.push({ kind: "buffer", bufferId: id })
    this.active = this.entries.length - 1
  }

  /** Adds a preview's tab after the active tab, and activates it. */
  addPreview(p: MarkdownPreview): void {
    const at = this.active + 1
    this.entries.splice(at, 0, { kind: "preview", preview: p })
    this.active = at
  }

  /** Activates a tab; the index wraps around. */
  activate(index: number): void {
    const n = this.entries.length
    if (n === 0) return
    this.active = ((index % n) + n) % n
  }

  /** Takes a tab out. The tab at its place, or else the last one, becomes
   * active when it was; a tab before the active one keeps that active. */
  remove(index: number): void {
    if (index < 0 || index >= this.entries.length) return
    this.entries.splice(index, 1)
    if (index < this.active) this.active--
    this.active = Math.min(this.active, this.entries.length - 1)
  }

  removeBuffer(id: number): void {
    this.remove(this.findBuffer(id))
  }

  removePreview(p: MarkdownPreview): void {
    this.remove(this.findPreview(p))
  }
}
