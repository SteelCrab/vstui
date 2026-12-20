// Small drawing helpers on top of OpenTUI's cell buffer.

import type { OptimizedBuffer, RGBA } from "@opentui/core"

/** Cells a string takes on screen (wide CJK chars take two). */
export function width(s: string): number {
  return Bun.stringWidth(s)
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** The user-perceived chars of `s`: a char with its combining marks, an
 * emoji sequence. Text is cut only between them. */
export function chars(s: string): string[] {
  return Array.from(graphemes.segment(s), (g) => g.segment)
}

/** Inclusive terminal cells, snapped outwards to whole graphemes. */
export function cellFragment(text: string, from: number, to: number) {
  if (from === 0 && to === Infinity) return { left: 0, value: text }
  let at = 0
  let left = 0
  let value = ""
  for (const { segment: ch } of graphemes.segment(text)) {
    const next = at + width(ch)
    if (at > to) break
    if (next <= from) left = next
    else value += ch
    at = next
  }
  return { left, value }
}

/** The longest start of `s` at most `max` cells wide, cut between chars. */
function head(s: string, max: number): string {
  let out = ""
  let used = 0
  for (const ch of chars(s)) {
    const w = width(ch)
    if (used + w > max) break
    out += ch
    used += w
  }
  return out
}

/** Cuts `s` to at most `max` cells, ending with an ellipsis when cut. A
 * wide (CJK) char is never cut in half. */
export function fit(s: string, max: number): string {
  if (max <= 0) return ""
  if (width(s) <= max) return s
  return head(s, max - 1) + "…"
}

/** Marks that never start a line, and marks that never end one (kinsoku). */
const CLOSING = "、。，．・：；？！）」』】〕〉》｝ー…,.;:!?)]}%"
const OPENING = "（「『【〔〈《｛([{"

/** The pieces a line may break between: words, and each wide Chinese or
 * Japanese char on its own, with the marks that stay with them. Korean
 * breaks at spaces only, as its words are written apart. `space` tells
 * whether white space came before the piece. An opening mark sticks to
 * what follows it only when no space comes between them. */
function pieces(s: string): { text: string; space: boolean }[] {
  const out: { text: string; space: boolean }[] = []
  let word = ""
  // Opening marks waiting for what follows, and whether a space came before them.
  let prefix = ""
  let prefixSpace = false
  let space = false
  const push = (text: string) => {
    out.push({ text: prefix + text, space: prefix ? prefixSpace : space })
    prefix = ""
    space = false
  }
  const flush = () => {
    if (word) push(word)
    word = ""
  }
  for (const ch of chars(s)) {
    if (/^\s+$/.test(ch)) {
      flush()
      if (prefix) push("")
      space = out.length > 0
      continue
    }
    if (CLOSING.includes(ch) && !space && !prefix && (word || out.length > 0)) {
      if (word) word += ch
      else out[out.length - 1]!.text += ch
      continue
    }
    if (OPENING.includes(ch)) {
      flush()
      if (!prefix) prefixSpace = space
      prefix += ch
      space = false
      continue
    }
    if (width(ch) > 1 && !/\p{Script=Hangul}/u.test(ch)) {
      flush()
      push(ch)
      continue
    }
    word += ch
  }
  flush()
  if (prefix) push("")
  return out
}

/** The start of `rest` that fits `max` cells, at least one char. It does
 * not leave a closing mark to start the next line when it can help it. */
function cutWord(rest: string, max: number): string {
  const cut = head(rest, max) || chars(rest)[0]!
  const next = chars(rest.slice(cut.length))[0]
  const kept = chars(cut)
  if (next && CLOSING.includes(next) && kept.length > 1) return kept.slice(0, -1).join("")
  return cut
}

/** Lines of at most `max` cells (one at least), broken at spaces and
 * between wide (CJK) chars; a word longer than a line is broken between
 * chars. A line break in `s` starts a new line, and an empty line stays,
 * so paragraphs stay apart; a tab is white space. */
export function wrap(s: string, max: number): string[] {
  const room = Math.max(1, max)
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/\n+$/, "")
    .split("\n")
    .flatMap((paragraph) => (/^\s*$/.test(paragraph) ? [""] : wrapParagraph(paragraph, room)))
    .filter((line, i, all) => line !== "" || all.length > 1)
}

function wrapParagraph(s: string, max: number): string[] {
  const lines: string[] = []
  let line = ""
  for (const piece of pieces(s)) {
    const joined = line ? `${line}${piece.space ? " " : ""}${piece.text}` : piece.text
    if (width(joined) <= max) {
      line = joined
      continue
    }
    if (line) lines.push(line)
    let rest = piece.text
    while (width(rest) > max) {
      const cut = cutWord(rest, max)
      lines.push(cut)
      rest = rest.slice(cut.length)
    }
    line = rest
  }
  if (line) lines.push(line)
  return lines
}

export function fill(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, bg: RGBA): void {
  if (w > 0 && h > 0) buf.fillRect(x, y, w, h, bg)
}

/** A one-cell outline, with the caller's existing panel background inside. */
export function outline(buf: OptimizedBuffer, x: number, y: number, w: number, h: number, ink: RGBA, bg: RGBA): void {
  if (w < 2 || h < 2) return
  const line = "─".repeat(w - 2)
  buf.drawText("╭" + line + "╮", x, y, ink, bg)
  buf.drawText("╰" + line + "╯", x, y + h - 1, ink, bg)
  for (let row = 1; row < h - 1; row++) {
    buf.drawText("│", x, y + row, ink, bg)
    buf.drawText("│", x + w - 1, y + row, ink, bg)
  }
}

/** Draws text cut to `max` cells. Returns the cells used. */
export function text(buf: OptimizedBuffer, x: number, y: number, s: string, max: number, fg: RGBA, bg: RGBA, bold = false): number {
  const cut = fit(s, max)
  if (cut) buf.drawText(cut, x, y, fg, bg, bold ? 1 : 0)
  return width(cut)
}
