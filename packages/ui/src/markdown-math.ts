// Math in Markdown (`markdown.math.enabled`): `$…$` inline and `$$…$$`
// blocks, as VS Code's KaTeX plugin finds them. The preview shows the TeX
// source in a style of its own; nothing is rendered.

import type { MarkdownIt, StateBlock, StateInline } from "markdown-it"

/** Where a search for a closing `$` found none: no `$` after it closes
 * math either, so the text with many dollars is searched once, not once
 * per dollar. By inline text being parsed, and the end it is parsed to
 * (a link's text is parsed to an end of its own). */
const noCloser = new WeakMap<StateInline, { max: number; from: number }>()
/** The same for `$$`, which has no end to look within. */
const noDisplayCloser = new WeakMap<StateInline, number>()

/** Inline math: `$x$` (no white space inside the dollars, no digit after
 * the closing one, so "$5 and $10" stays text) or `$$x$$`. */
function mathInline(state: StateInline, silent: boolean): boolean {
  const src = state.src
  const start = state.pos
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false
  const display = src.charCodeAt(start + 1) === 0x24
  const open = display ? 2 : 1
  let end = -1
  if (display) {
    if (start >= (noDisplayCloser.get(state) ?? Infinity)) return false
    end = src.indexOf("$$", start + 2)
    if (end < 0) noDisplayCloser.set(state, start)
  } else {
    const first = src[start + 1]
    if (first === undefined || /\s/.test(first)) return false
    const known = noCloser.get(state)
    if (known && known.max === state.posMax && start >= known.from) return false
    for (let i = start + 1; i < state.posMax; i++) {
      const c = src[i]
      if (c === "\\") {
        i++
        continue
      }
      if (c === "$" && !/\s/.test(src[i - 1]!) && !/[0-9]/.test(src[i + 1] ?? "")) {
        end = i
        break
      }
    }
    if (end < 0) noCloser.set(state, { max: state.posMax, from: start })
  }
  if (end < 0 || end > state.posMax || end === start + open) return false
  if (!silent) {
    const token = state.push("math_inline", "math", 0)
    token.content = src.slice(start + open, end)
    token.markup = display ? "$$" : "$"
  }
  state.pos = end + open
  return true
}

/** Block math: lines from one starting with `$$` to one ending with `$$`. */
function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const lineText = (line: number) => state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line])
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false
  const first = lineText(startLine)
  if (!first.startsWith("$$")) return false
  if (silent) return true
  const rest = first.slice(2)
  let content: string[]
  let last = startLine
  if (rest.trimEnd().endsWith("$$")) {
    content = [rest.trimEnd().slice(0, -2)]
  } else {
    content = rest.trim() ? [rest] : []
    let line = startLine + 1
    let closed = false
    for (; line < endLine; line++) {
      const text = lineText(line)
      if (state.sCount[line]! < state.blkIndent && text.trim()) break
      if (text.trimEnd().endsWith("$$")) {
        const head = text.trimEnd().slice(0, -2)
        if (head.trim()) content.push(head)
        closed = true
        break
      }
      content.push(text)
    }
    last = closed ? line : line - 1
  }
  state.line = last + 1
  const token = state.push("math_block", "math", 0)
  token.block = true
  token.content = content.join("\n").trim()
  token.map = [startLine, state.line]
  token.markup = "$$"
  return true
}

/** Adds the math rules to `md`. */
export function mathPlugin(md: MarkdownIt): void {
  md.inline.ruler.after("escape", "math_inline", mathInline)
  md.block.ruler.after("blockquote", "math_block", mathBlock, { alt: ["paragraph", "reference", "blockquote", "list"] })
}
