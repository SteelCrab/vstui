// A one-line text field: its text, cursor and selection. Used by the find
// bar and the picker.

import { chars, width } from "./draw"
import { isPrintable, type KeyInput } from "./keymap"

export class LineInput {
  /** One entry per char (code point), so Korean and emoji move as one. */
  protected chars: string[] = []
  /** Track draft edits without joining every inactive input on each redraw. */
  revision = 0
  get empty(): boolean { return this.chars.length === 0 }

  /** Index into the chars. */
  cursor = 0
  /** Where the selection starts; it ends at the cursor. Null without one. */
  protected anchor: number | null = null

  get text(): string {
    return this.chars.join("")
  }

  /** Replaces the text and puts the cursor at its end. */
  set(text: string): void {
    if (this.text !== text) this.revision++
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
    this.revision++
    return true
  }

  /** Inserts at the cursor, over the selection. Line breaks become spaces. */
  insert(text: string): void {
    this.insertText(text.replace(/\r?\n|\r/g, " "))
  }

  protected insertText(text: string): void {
    this.deleteSelection()
    const added = [...text]
    // A large bracketed paste can exceed the engine's argument limit.
    if (added.length > 8192) this.chars = this.chars.slice(0, this.cursor).concat(added, this.chars.slice(this.cursor))
    else this.chars.splice(this.cursor, 0, ...added)
    this.cursor += added.length
    if (added.length) this.revision++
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
        if (!this.deleteSelection() && this.cursor > 0) {
          this.chars.splice(--this.cursor, 1)
          this.revision++
        }
        return true
      case "delete":
        if (!this.deleteSelection() && this.cursor < this.chars.length) {
          this.chars.splice(this.cursor, 1)
          this.revision++
        }
        return true
    }
    if (k.ctrl || k.meta || k.option) return false
    const text = k.name === "space" ? " " : k.sequence
    if (!isPrintable(text)) return false
    this.insert(text)
    return true
  }

  /** The part of the text that fits in `max` cells with the cursor on
   * screen, the cursor's cell, and the cells of the selection shown.
   * The caller can hide a fixed prefix before the cursor. */
  view(max: number, skip = 0, limit = this.chars.length): { text: string; cursor: number; selection?: { start: number; end: number } } {
    // Walk out from the cursor so long JSON values only measure the visible part.
    // A quoted block added from chat keeps its original line breaks on the wire.
    const visible = (i: number) => this.chars[i] === "\n" ? "↵" : this.chars[i] === "\t" ? "    " : this.chars[i]!
    let start = this.cursor
    let text = ""
    while (start > 0 && start > skip) {
      const next = visible(start - 1) + text
      if (width(next) >= max) break
      text = next
      start--
    }
    const cursor = width(text)
    let end = this.cursor
    while (end < limit) {
      const ch = visible(end)
      if (width(text + ch) > max) break
      text += ch
      end++
    }
    const sel = this.selection()
    const from = sel ? Math.max(sel.start, start) : 0
    const to = sel ? Math.min(sel.end, end) : 0
    if (!sel || from >= to) return { text, cursor }
    const cells = (a: number, b: number) => width(this.chars.slice(a, b).join("").replaceAll("\n", "↵").replaceAll("\t", "    "))
    return { text, cursor, selection: { start: cells(start, from), end: cells(start, to) } }
  }
}

/** A legacy terminal may report Shift+Enter or Ctrl+J as a bare LF. */
export function isChatNewline(k: KeyInput): boolean {
  if (k.name === "linefeed" || k.sequence === "\n") return true
  if (k.super) return false
  if (k.ctrl) return k.name === "j" && !k.shift && !k.meta && !k.option
  return (k.name === "return" || k.name === "enter") && (k.shift || k.meta || k.option)
}

/** Chat keeps explicit newlines. Other text fields continue to paste a single line. */
export class ChatInput extends LineInput {
  private indexed = -1
  private starts: number[] = []
  private goal?: number

  private get lines(): number[] {
    if (this.indexed !== this.revision) {
      const starts = [0]
      for (let i = 0; i < this.chars.length; i++) if (this.chars[i] === "\n") starts.push(i + 1)
      this.starts = starts
      this.indexed = this.revision
    }
    return this.starts
  }

  get lineCount(): number { return this.lines.length }

  private end(row: number): number {
    const next = this.lines[row + 1]
    return next === undefined ? this.chars.length : next - 1
  }

  override set(text: string): void {
    this.goal = undefined
    super.set(text.replace(/\r\n?/g, "\n"))
  }

  override insert(text: string): void {
    this.goal = undefined
    this.insertText(text.replace(/\r\n?/g, "\n"))
  }

  private erase(start: number, end: number): void {
    this.goal = undefined
    this.anchor = null
    this.cursor = start
    if (end <= start) return
    this.chars.splice(start, end - start)
    this.revision++
  }

  beforeCursor(length: number): string {
    return this.chars.slice(Math.max(0, this.cursor - length), this.cursor).join("")
  }

  replaceBeforeCursor(length: number, text: string): void {
    this.erase(Math.max(0, this.cursor - length), this.cursor)
    this.insert(text)
  }

  /** Delete one logical line. Leave the cursor at the start of the next
   * line, or at the end of the previous one when deleting the last line. */
  deleteLine(): void {
    const row = this.lines.findLastIndex(start => start <= this.cursor)
    const start = this.lines[row]!
    const next = this.lines[row + 1]
    if (next !== undefined) this.erase(start, next)
    else this.erase(Math.max(0, start - 1), this.chars.length)
  }

  override key(k: KeyInput): boolean {
    if (k.name === "backspace" && k.super && !k.shift && !k.ctrl && !k.meta && !k.option && !this.selection()) {
      const start = this.lines.findLast(start => start <= this.cursor)!
      this.erase(start, this.cursor)
      return true
    }
    if (isChatNewline(k)) {
      this.insert("\n")
      return true
    }
    const vertical = k.name === "up" || k.name === "down"
    if (!vertical) this.goal = undefined
    if (!vertical && k.name !== "home" && k.name !== "end") return super.key(k)
    const row = this.lines.findLastIndex(start => start <= this.cursor)
    this.anchor = null
    if (!vertical) {
      this.cursor = k.name === "home" ? this.lines[row]! : this.end(row)
      return true
    }
    const target = row + (k.name === "up" ? -1 : 1)
    const start = this.lines[target]
    if (start === undefined) return true
    // Keep the desired display column when crossing shorter or empty lines.
    this.goal ??= width(this.chars.slice(this.lines[row], this.cursor).join("").replaceAll("\t", "    "))
    let column = 0
    this.cursor = start
    for (const part of chars(this.chars.slice(start, this.end(target)).join(""))) {
      column += part === "\t" ? 4 : width(part)
      if (column > this.goal) break
      this.cursor += [...part].length
    }
    return true
  }

  visible(columns: number, rows: number): { lines: string[]; row: number; cursor: number } {
    const starts = this.lines
    const row = starts.findLastIndex(start => start <= this.cursor)
    const first = Math.max(0, Math.min(row - Math.floor(rows / 2), starts.length - rows))
    const current = this.view(columns, starts[row], this.end(row))
    const lines = starts.slice(first, first + rows).map((start, offset) => first + offset === row
      ? current.text
      : this.chars.slice(start, Math.min(this.end(first + offset), start + columns)).join("").replaceAll("\t", "    "))
    return { lines, row: row - first, cursor: current.cursor }
  }
}
