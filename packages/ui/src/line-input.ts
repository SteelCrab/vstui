// A one-line text field: its text and cursor. Used by the find bar and the picker.

import { width } from "./draw"
import { isPrintable, type KeyInput } from "./keymap"

export class LineInput {
  /** One entry per char (code point), so Korean and emoji move as one. */
  private chars: string[] = []
  /** Index into the chars. */
  cursor = 0

  get text(): string {
    return this.chars.join("")
  }

  /** Replaces the text and puts the cursor at its end. */
  set(text: string): void {
    this.chars = [...text]
    this.cursor = this.chars.length
  }

  /** Inserts at the cursor. Line breaks become spaces. */
  insert(text: string): void {
    const added = [...text.replace(/\r?\n|\r/g, " ")]
    this.chars.splice(this.cursor, 0, ...added)
    this.cursor += added.length
  }

  /** Handles an editing or moving key. Returns false for a key it does not use. */
  key(k: KeyInput): boolean {
    switch (k.name) {
      case "left":
        this.cursor = Math.max(0, this.cursor - 1)
        return true
      case "right":
        this.cursor = Math.min(this.chars.length, this.cursor + 1)
        return true
      case "home":
        this.cursor = 0
        return true
      case "end":
        this.cursor = this.chars.length
        return true
      case "backspace":
        if (this.cursor > 0) this.chars.splice(--this.cursor, 1)
        return true
      case "delete":
        this.chars.splice(this.cursor, 1)
        return true
    }
    if (k.ctrl || k.meta || k.option) return false
    const text = k.name === "space" ? " " : k.sequence
    if (!isPrintable(text)) return false
    this.insert(text)
    return true
  }

  /** The part of the text that fits in `max` cells with the cursor on screen, and the cursor's cell. */
  view(max: number): { text: string; cursor: number } {
    let start = 0
    while (start < this.cursor && width(this.chars.slice(start, this.cursor).join("")) >= max) start++
    let text = this.chars.slice(start, this.cursor).join("")
    const cursor = width(text)
    for (const ch of this.chars.slice(this.cursor)) {
      if (width(text + ch) > max) break
      text += ch
    }
    return { text, cursor }
  }
}
