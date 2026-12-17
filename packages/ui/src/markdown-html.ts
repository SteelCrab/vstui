// Raw HTML in Markdown. VS Code shows it sanitized; a terminal shows its
// text: tags go, `<br>` and block tags break the line, `<img>` is an image,
// `<a href>` a link, `<details><summary>` the summary line and then the
// content. Nothing in it runs.

/** A piece of text and how it looks. */
export type HtmlRun = { text: string; bold?: boolean; italic?: boolean; code?: boolean; strike?: boolean; href?: string }

export type HtmlPiece = { kind: "text"; runs: HtmlRun[] } | { kind: "image"; src: string; alt: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…", mdash: "—", ndash: "–" }

/** Replaces character references such as `&amp;` and `&#x41;`. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (all, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all
    }
    return ENTITIES[name.toLowerCase()] ?? all
  })
}

/** The value of attribute `name` in a tag's text, decoded. */
export function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag)
  if (!m) return undefined
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? "")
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
  const m = /^<(\/?)([a-zA-Z][\w-]*)/.exec(html)
  if (!m) return { kind: "none" }
  const close = m[1] === "/"
  const name = m[2]!.toLowerCase()
  if (name === "br") return { kind: "break" }
  if (name === "img" && !close) return { kind: "image", src: attribute(html, "src") ?? "", alt: attribute(html, "alt") ?? "" }
  if (name === "a") return close ? { kind: "linkEnd" } : { kind: "link", href: attribute(html, "href") ?? "" }
  const style = BOLD.has(name) ? "bold" : ITALIC.has(name) ? "italic" : CODE.has(name) ? "code" : STRIKE.has(name) ? "strike" : null
  return style ? { kind: "style", style, on: !close } : { kind: "none" }
}

/** The text and images of a block of HTML. Text runs hold `\n` where a
 * line breaks; blank lines at the ends are dropped. */
export function htmlPieces(html: string): HtmlPiece[] {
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
  const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g
  for (const m of html.matchAll(tags)) {
    const [all, slash, rawName, , text] = m
    if (all.startsWith("<!--")) continue
    if (text !== undefined || all === "<") {
      if (depth.hidden > 0) continue
      const decoded = decodeEntities(text ?? "<")
      push(depth.pre > 0 ? decoded : decoded.replace(/\s+/g, " "))
      continue
    }
    const name = rawName!.toLowerCase()
    const close = slash === "/"
    if (HIDDEN.has(name)) {
      depth.hidden = Math.max(0, depth.hidden + (close ? -1 : 1))
      continue
    }
    if (depth.hidden > 0) continue
    const step = close ? -1 : all.endsWith("/>") ? 0 : 1
    if (BOLD.has(name)) depth.bold = Math.max(0, depth.bold + step)
    if (ITALIC.has(name)) depth.italic = Math.max(0, depth.italic + step)
    if (CODE.has(name)) depth.code = Math.max(0, depth.code + step)
    if (STRIKE.has(name)) depth.strike = Math.max(0, depth.strike + step)
    if (name === "pre") depth.pre = Math.max(0, depth.pre + step)
    if (name === "br") push("\n")
    else if (name === "img" && !close) {
      flush()
      pieces.push({ kind: "image", src: attribute(all, "src") ?? "", alt: attribute(all, "alt") ?? "" })
    } else if (name === "a") href = close ? undefined : (attribute(all, "href") ?? "")
    else if (name === "td" || name === "th") {
      if (!close) push(" ")
    } else if (BLOCK.has(name)) {
      push("\n")
      if (!close && name === "li") push("• ")
      if (!close && name === "summary") push("▾ ")
      if (name === "hr") push("───\n")
    }
  }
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
