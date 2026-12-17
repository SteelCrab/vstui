// Raw HTML in Markdown. VS Code shows it sanitized; a terminal shows its
// text: tags go, `<br>` and block tags break the line, `<img>` is an image,
// `<a href>` a link, `<details><summary>` the summary line and then the
// content. Nothing in it runs.

/** A piece of text and how it looks. */
export type HtmlRun = { text: string; bold?: boolean; italic?: boolean; code?: boolean; strike?: boolean; href?: string }

export type HtmlPiece = { kind: "text"; runs: HtmlRun[] } | { kind: "image"; src: string; alt: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…", mdash: "—", ndash: "–" }

/** C0 and C1 controls other than tab and line breaks, and DEL: they would
 * reach the terminal. */
export const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

/** `s` without control characters. */
export function printable(s: string): string {
  return s.replace(CONTROL, "")
}

/** Replaces character references such as `&amp;` and `&#x41;`. One of a
 * control character is U+FFFD, as markdown-it makes it. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (all, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      if (code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return all
      const char = String.fromCodePoint(code)
      return printable(char) ? char : "\ufffd"
    }
    return ENTITIES[name.toLowerCase()] ?? all
  })
}

/** HTML past this many chars of one block is not shown. */
export const MAX_HTML_CHARS = 100_000

/** A tag: its name in lower case, its attributes (decoded; the first of a
 * name counts), and where it ends. */
type Tag = { name: string; close: boolean; selfClosing: boolean; attrs: Map<string, string>; end: number }

const LT = 60
const GT = 62
const SLASH = 47
const EQUALS = 61
const DQUOTE = 34
const SQUOTE = 39
const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13)
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
/** `[\w-]` */
const isNameChar = (c: number) => isLetter(c) || (c >= 48 && c <= 57) || c === 45 || c === 95

/** The tag that starts at the `<` at `at`, or null when none does. A tag
 * ends at the first `>` outside quotes. It holds no `<` (but in quotes when
 * `ltInQuotes`): a `<` that starts no tag is read only up to the next `<`,
 * so reading a block from each `<` in turn reads it about once. */
function readTag(s: string, at: number, ltInQuotes = false): Tag | null {
  let i = at + 1
  const close = s.charCodeAt(i) === SLASH
  if (close) i++
  if (!isLetter(s.charCodeAt(i))) return null
  const from = i
  while (i < s.length && isNameChar(s.charCodeAt(i))) i++
  const name = s.slice(from, i).toLowerCase()
  const attrs = new Map<string, string>()
  while (i < s.length) {
    const c = s.charCodeAt(i)
    if (c === GT) return { name, close, selfClosing: s.charCodeAt(i - 1) === SLASH, attrs, end: i + 1 }
    if (c === LT) return null
    if (isSpace(c) || c === SLASH) {
      i++
      continue
    }
    // An attribute: its name, then maybe `=` and a value.
    const nameFrom = i
    i++
    while (i < s.length) {
      const d = s.charCodeAt(i)
      if (isSpace(d) || d === GT || d === LT || d === SLASH || d === EQUALS) break
      i++
    }
    const attr = s.slice(nameFrom, i).toLowerCase()
    let j = i
    while (j < s.length && isSpace(s.charCodeAt(j))) j++
    if (s.charCodeAt(j) !== EQUALS) {
      if (!attrs.has(attr)) attrs.set(attr, "")
      continue
    }
    j++
    while (j < s.length && isSpace(s.charCodeAt(j))) j++
    const quote = s.charCodeAt(j)
    let value: string
    if (quote === DQUOTE || quote === SQUOTE) {
      let k = j + 1
      while (k < s.length) {
        const d = s.charCodeAt(k)
        if (d === quote || (d === LT && !ltInQuotes)) break
        k++
      }
      if (s.charCodeAt(k) !== quote) return null
      value = s.slice(j + 1, k)
      i = k + 1
    } else {
      let k = j
      while (k < s.length) {
        const d = s.charCodeAt(k)
        if (isSpace(d) || d === GT || d === LT) break
        k++
      }
      value = s.slice(j, k)
      i = k
    }
    if (!attrs.has(attr)) attrs.set(attr, decodeEntities(value))
  }
  return null
}

/** Tags whose content is never shown. */
const HIDDEN = new Set(["script", "style", "template", "textarea", "iframe", "object", "noscript", "head", "title"])
/** Tags that start and end a line. */
const BLOCK = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "tr",
  "table",
  "details",
  "summary",
  "blockquote",
  "pre",
  "hr",
  "section",
  "center",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "article",
  "header",
  "footer",
  "picture",
])
const BOLD = new Set(["b", "strong", "h1", "h2", "h3", "h4", "h5", "h6", "summary", "th", "dt"])
const ITALIC = new Set(["i", "em", "cite"])
const CODE = new Set(["code", "kbd", "samp", "tt", "pre"])
const STRIKE = new Set(["s", "del", "strike"])

/** What an inline HTML tag (`html_inline`) does to the text after it. */
export type InlineTag =
  | { kind: "break" }
  | { kind: "image"; src: string; alt: string }
  | { kind: "link"; href: string }
  | { kind: "linkEnd" }
  | { kind: "style"; style: "bold" | "italic" | "code" | "strike"; on: boolean }
  | { kind: "none" }

export function inlineTag(html: string): InlineTag {
  // markdown-it found the tag: a `<` in quotes is a part of it.
  const tag = readTag(html, 0, true)
  if (!tag) return { kind: "none" }
  const { name, close, attrs } = tag
  if (name === "br") return { kind: "break" }
  if (name === "img" && !close) return { kind: "image", src: attrs.get("src") ?? "", alt: attrs.get("alt") ?? "" }
  if (name === "a") return close ? { kind: "linkEnd" } : { kind: "link", href: attrs.get("href") ?? "" }
  const style = BOLD.has(name) ? "bold" : ITALIC.has(name) ? "italic" : CODE.has(name) ? "code" : STRIKE.has(name) ? "strike" : null
  return style ? { kind: "style", style, on: !close } : { kind: "none" }
}

/** The text and images of a block of HTML. Text runs hold `\n` where a
 * line breaks; blank lines at the ends are dropped. A block longer than
 * `MAX_HTML_CHARS` ends with "…" there. */
export function htmlPieces(source: string): HtmlPiece[] {
  const cut = source.length > MAX_HTML_CHARS
  const html = cut ? source.slice(0, MAX_HTML_CHARS) : source
  const pieces: HtmlPiece[] = []
  let runs: HtmlRun[] = []
  const depth = { bold: 0, italic: 0, code: 0, strike: 0, pre: 0, hidden: 0 }
  let href: string | undefined
  const push = (text: string) => {
    if (!text) return
    runs.push({ text, bold: depth.bold > 0, italic: depth.italic > 0, code: depth.code > 0, strike: depth.strike > 0, href })
  }
  const flush = () => {
    const text = trimRuns(runs)
    if (text.length > 0) pieces.push({ kind: "text", runs: text })
    runs = []
  }
  const text = (raw: string) => {
    if (depth.hidden > 0) return
    const decoded = decodeEntities(raw)
    push(depth.pre > 0 ? decoded : decoded.replace(/\s+/g, " "))
  }
  for (let i = 0; i < html.length; ) {
    const lt = html.indexOf("<", i)
    if (lt !== i) {
      const end = lt < 0 ? html.length : lt
      text(html.slice(i, end))
      i = end
      continue
    }
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    const tag = readTag(html, i)
    if (!tag) {
      text("<")
      i++
      continue
    }
    i = tag.end
    const { name, close, attrs } = tag
    if (HIDDEN.has(name)) {
      depth.hidden = Math.max(0, depth.hidden + (close ? -1 : 1))
      continue
    }
    if (depth.hidden > 0) continue
    const step = close ? -1 : tag.selfClosing ? 0 : 1
    if (BOLD.has(name)) depth.bold = Math.max(0, depth.bold + step)
    if (ITALIC.has(name)) depth.italic = Math.max(0, depth.italic + step)
    if (CODE.has(name)) depth.code = Math.max(0, depth.code + step)
    if (STRIKE.has(name)) depth.strike = Math.max(0, depth.strike + step)
    if (name === "pre") depth.pre = Math.max(0, depth.pre + step)
    if (name === "br") push("\n")
    else if (name === "img" && !close) {
      flush()
      pieces.push({ kind: "image", src: attrs.get("src") ?? "", alt: attrs.get("alt") ?? "" })
    } else if (name === "a") href = close ? undefined : (attrs.get("href") ?? "")
    else if (name === "td" || name === "th") {
      if (!close) push(" ")
    } else if (BLOCK.has(name)) {
      push("\n")
      if (!close && name === "li") push("• ")
      if (!close && name === "summary") push("▾ ")
      if (name === "hr") push("───\n")
    }
  }
  if (cut) runs.push({ text: "\n" }, { text: "…" })
  flush()
  return pieces
}

/** Runs without blank lines at the ends, and with at most one blank line
 * in a row; spaces at the start and end of each line go. */
function trimRuns(runs: HtmlRun[]): HtmlRun[] {
  // Split into lines of runs, then join again.
  const lines: HtmlRun[][] = [[]]
  for (const run of runs) {
    const parts = run.text.split("\n")
    parts.forEach((part, i) => {
      if (i > 0) lines.push([])
      if (part) lines[lines.length - 1]!.push({ ...run, text: part })
    })
  }
  const trimmed = lines.map((line) => {
    if (line.length === 0) return line
    const out = line.map((r) => ({ ...r }))
    out[0]!.text = out[0]!.text.replace(/^ +/, "")
    out[out.length - 1]!.text = out[out.length - 1]!.text.replace(/ +$/, "")
    return out.filter((r) => r.text)
  })
  const kept: HtmlRun[][] = []
  for (const line of trimmed) {
    const blank = line.length === 0
    if (blank && (kept.length === 0 || kept[kept.length - 1]!.length === 0)) continue
    kept.push(line)
  }
  while (kept.length > 0 && kept[kept.length - 1]!.length === 0) kept.pop()
  const out: HtmlRun[] = []
  kept.forEach((line, i) => {
    if (i > 0) out.push({ text: "\n" })
    out.push(...line)
  })
  return out
}
