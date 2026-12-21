// Colors for Markdown source in the draft editor, found line by line. Columns
// are display cells, as the editor's highlights take them.

export type SourceStyle = "heading" | "marker" | "code" | "fence" | "link" | "url" | "strong" | "emphasis" | "rule" | "done"
export type SourceSpan = { line: number; start: number; end: number; style: SourceStyle }

/** Longer drafts show plain text: highlighting runs after every edit. */
export const MAX_STYLED_CHARS = 500_000

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^( {0,3}#{1,6})(?:[ \t]|$)/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const QUOTE = /^(?: {0,3}>[ \t]?)+/
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\](?:[ \t]|$))?/

/** The display cell each UTF-16 index of `line` starts at; tabs advance to the next stop. */
function cellStarts(line: string, tabWidth: number): number[] {
  const out: number[] = []
  let cell = 0
  for (const char of line) {
    for (let i = 0; i < char.length; i++) out.push(cell)
    cell = char === "\t" ? cell + tabWidth - (cell % tabWidth) : cell + Bun.stringWidth(char)
  }
  out.push(cell)
  return out
}

/** Inline code, links, strong and emphasis in `text` from index `from`. */
function inline(text: string, from: number, add: (start: number, end: number, style: SourceStyle) => void): void {
  const taken = new Array<boolean>(text.length).fill(false)
  const claim = (start: number, end: number) => {
    for (let i = start; i < end; i++) if (taken[i]) return false
    taken.fill(true, start, end)
    return true
  }
  const rest = text.slice(from)
  for (const m of rest.matchAll(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)|``/g)) {
    const start = from + m.index
    if (claim(start, start + m[0].length)) add(start, start + m[0].length, "code")
  }
  for (const m of rest.matchAll(/!?\[([^\]\n]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)|<(?:https?|mailto):[^>\s]+>/g)) {
    const start = from + m.index
    const end = start + m[0].length
    if (!claim(start, end)) continue
    if (m[0].startsWith("<")) add(start, end, "url")
    else {
      const label = m[0].indexOf("]")
      add(start, start + label + 1, "link")
      add(start + label + 1, end, "url")
    }
  }
  for (const m of rest.matchAll(/(\*\*|__)(?=\S)[\s\S]*?\S\1/g)) {
    const start = from + m.index
    if (claim(start, start + m[0].length)) add(start, start + m[0].length, "strong")
  }
  for (const m of rest.matchAll(/(?<![\w*])([*_])(?=[^\s*_])[^*_\n]*?[^\s*_]\1(?![\w*])/g)) {
    const start = from + m.index
    if (claim(start, start + m[0].length)) add(start, start + m[0].length, "emphasis")
  }
}

/** Headings, list and quote markers, code, links and rules of a Markdown draft. */
export function markdownSourceSpans(text: string, tabWidth = 4): SourceSpan[] {
  if (text.length > MAX_STYLED_CHARS) return []
  const spans: SourceSpan[] = []
  let fence: string | null = null
  text.split("\n").forEach((line, n) => {
    if (!line) return
    let cells: number[] | undefined
    const add = (start: number, end: number, style: SourceStyle) => {
      cells ??= cellStarts(line, tabWidth)
      if (end > start) spans.push({ line: n, start: cells[start]!, end: cells[end]!, style })
    }
    const open = FENCE.exec(line)
    if (fence !== null) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && !line.slice(open[0].length).trim()) {
        fence = null
        add(0, line.length, "fence")
      } else add(0, line.length, "code")
      return
    }
    if (open) {
      fence = open[1]!
      return add(0, line.length, "fence")
    }
    if (RULE.test(line)) return add(0, line.length, "rule")
    const quote = QUOTE.exec(line)
    let at = quote ? quote[0].length : 0
    if (quote) add(0, at, "marker")
    const body = line.slice(at)
    const heading = HEADING.exec(body)
    if (heading) {
      add(at, at + heading[1]!.length, "marker")
      add(at + heading[1]!.length, line.length, "heading")
      return inline(line, at + heading[1]!.length, add)
    }
    const item = ITEM.exec(body)
    if (item) {
      const marker = at + item[1]!.length
      add(marker, marker + item[2]!.length, "marker")
      at = marker + item[2]!.length + item[3]!.length
      if (item[4]) {
        add(at, at + 3, "marker")
        at += item[4].length
        if (item[4][1] !== " ") return add(at, line.length, "done")
      }
    }
    inline(line, at, add)
  })
  return spans
}
