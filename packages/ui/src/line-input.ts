// A one-line text field: its text, cursor and selection. Used by the find
// bar and the picker.

import { width } from "./draw"
import { isPrintable, type KeyInput } from "./keymap"

export class LineInput {
  /** One entry per char (code point), so Korean and emoji move as one. */
  private chars: string[] = []
  /** Index into the chars. */
  cursor = 0
  /** Where the selection starts; it ends at the cursor. Null without one. */
  private anchor: number | null = null

  get text(): string {
    return this.chars.join("")
  }

  /** Replaces the text and puts the cursor at its end. */
  set(text: string): void {
    this.chars = [...text]
    this.cursor = this.chars.length
    this.anchor = null
  }

  /** Selects from char `start` to the end, the cursor at the end: typing
   * replaces the selected text. */
  selectFrom(start: number): void {
    this.cursor = this.chars.length
    this.anchor = start < this.cursor ? Math.max(0, start) : null
  }

  /** The selected chars, `start` before `end`; null without a selection. */
  selection(): { start: number; end: number } | null {
    if (this.anchor === null || this.anchor === this.cursor) return null
    return { start: Math.min(this.anchor, this.cursor), end: Math.max(this.anchor, this.cursor) }
  }

  /** Removes the selected text; whether there was any. */
  private deleteSelection(): boolean {
    const sel = this.selection()
    this.anchor = null
    if (!sel) return false
    this.chars.splice(sel.start, sel.end - sel.start)
    this.cursor = sel.start
    return true
  }

  /** Inserts at the cursor, over the selection. Line breaks become spaces. */
  insert(text: string): void {
    this.deleteSelection()
    const added = [...text.replace(/\r?\n|\r/g, " ")]
    this.chars.splice(this.cursor, 0, ...added)
    this.cursor += added.length
  }

  /** Handles an editing or moving key. Returns false for a key it does not use. */
  key(k: KeyInput): boolean {
    const sel = this.selection()
    switch (k.name) {
      case "left":
        this.cursor = sel ? sel.start : Math.max(0, this.cursor - 1)
        this.anchor = null
        return true
      case "right":
        this.cursor = sel ? sel.end : Math.min(this.chars.length, this.cursor + 1)
        this.anchor = null
        return true
      case "home":
        this.cursor = 0
        this.anchor = null
        return true
      case "end":
        this.cursor = this.chars.length
        this.anchor = null
        return true
      case "backspace":
        if (!this.deleteSelection() && this.cursor > 0) this.chars.splice(--this.cursor, 1)
        return true
      case "delete":
        if (!this.deleteSelection()) this.chars.splice(this.cursor, 1)
        return true
    }
    if (k.ctrl || k.meta || k.option) return false
    const text = k.name === "space" ? " " : k.sequence
    if (!isPrintable(text)) return false
    this.insert(text)
    return true
  }

  /** The part of the text that fits in `max` cells with the cursor on
   * screen, the cursor's cell, and the cells of the selection shown. */
  view(max: number): { text: string; cursor: number; selection?: { start: number; end: number } } {
    let start = 0
    while (start < this.cursor && width(this.chars.slice(start, this.cursor).join("")) >= max) start++
    let text = this.chars.slice(start, this.cursor).join("")
    const cursor = width(text)
    let end = this.cursor
    for (const ch of this.chars.slice(this.cursor)) {
      if (width(text + ch) > max) break
      text += ch
      end++
    }
    const sel = this.selection()
    const from = sel ? Math.max(sel.start, start) : 0
    const to = sel ? Math.min(sel.end, end) : 0
    if (!sel || from >= to) return { text, cursor }
    const cells = (a: number, b: number) => width(this.chars.slice(a, b).join(""))
    return { text, cursor, selection: { start: cells(start, from), end: cells(start, to) } }
  }
}
