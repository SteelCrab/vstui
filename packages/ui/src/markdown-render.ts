// The Markdown preview's renderer: markdown-it (the parser VS Code's
// preview uses) turns the text into tokens; the layout turns the tokens
// into rows of styled cells for a pane `width` cells wide. Each block keeps
// the source lines it came from (`token.map`), for the scroll map between
// the editor and the preview.
//
// A document is untrusted: nesting, line length, table size, image count
// and the number of rows are bounded, and control characters are dropped,
// so a hostile file cannot freeze the window or write to the terminal.

import { TextAttributes } from "@opentui/core"
import type { StyleSpan } from "@vstui/protocol"
import MarkdownIt from "markdown-it"
import type { Token } from "markdown-it"
import { plural, t } from "./l10n"
import { CONTROL, htmlPieces, inlineTag, printable, type HtmlRun } from "./markdown-html"
import { Slugs } from "./markdown-links"
import { mathPlugin } from "./markdown-math"
import { diagramSource, MERMAID, mermaidRows } from "./mermaid"

/** The `markdown.*` settings that change what the preview shows. */
export type MarkdownSettings = {
  /** `markdown.preview.breaks` */
  breaks: boolean
  /** `markdown.preview.linkify` */
  linkify: boolean
  /** `markdown.preview.typographer` */
  typographer: boolean
  /** `markdown.math.enabled` */
  math: boolean
  /** `markdown.previewFrontMatter` */
  frontMatter: "hide" | "show"
}

/** VS Code's defaults. */
export const DEFAULT_MARKDOWN_SETTINGS: MarkdownSettings = { breaks: false, linkify: true, typographer: false, math: true, frontMatter: "hide" }

/** What a piece of text is; the view picks its colors by this. */
export type Role =
  | "text"
  | "heading"
  | "link"
  | "code"
  | "codeBlock"
  | "quoteBar"
  | "separator"
  | "bullet"
  | "border"
  | "math"
  | "image"
  | "dim"

export type Segment = {
  text: string
  role: Role
  /** OpenTUI text attributes: bold, italic, strikethrough. */
  attrs: number
  /** The link it belongs to, an index of `PreviewDoc.links`. */
  link?: number
  /** Preserve the original target when an image label wraps across rows. */
  imageRef?: number
  /** The highlight name of code, such as `keyword`. */
  syntax?: string
}

/** A background behind part of a row: a quote's or a code block's. */
export type Fill = { role: "quote" | "codeBlock"; from: number; to: number }

export type PreviewLine = {
  segments: Segment[]
  fills: Fill[]
}

export type PreviewLink = {
  /** As written, after markdown-it's normalizing. */
  href: string
  /** The first row it is on; -1 when it did not show. */
  row: number
}

/** An image drawn in the rows `row` to `row + rows`, from column `col`. */
export type PreviewImage = { src: string; alt: string; row: number; col: number; cols: number; rows: number }

/** Source lines `start` to `end` became rows `row` to `row + rows`. */
export type ScrollBlock = { start: number; end: number; row: number; rows: number }

export type HeadingInfo = { text: string; slug: string; level: number; line: number; row: number }

/** A task list item: its box shows at `row`, `col`, from source line `line`. */
export type TaskInfo = { done: boolean; line: number; row: number; col: number }

export type PreviewDoc = {
  width: number
  lines: PreviewLine[]
  links: PreviewLink[]
  /** Images drawn inline. */
  images: PreviewImage[]
  /** Every image the document names, as written, in order. */
  imageRefs: string[]
  /** The row near which each of `imageRefs` shows. */
  imageRefRows: number[]
  blocks: ScrollBlock[]
  headings: HeadingInfo[]
  tasks: TaskInfo[]
  /** Fenced code with a language that is highlighted (the first
   * `MAX_HIGHLIGHTED_FENCES`), from its first row. */
  fences: { language: string; code: string; row?: number; diagram?: { row: number; rows: number } }[]
}

export type LayoutOptions = {
  width: number
  textDiagrams?: boolean
  /** Rows starting with an automatic wrap, for copying text without introducing newlines. */
  onWrap?: (row: number, droppedSpace?: boolean) => void
  /** Optional link for an inline code span, resolved before wrapping. */
  inlineCodeLink?: (code: string) => string | undefined
  /** The style spans of each line of a fenced block, once known. */
  highlight?: (language: string, code: string) => StyleSpan[][] | undefined
  /** The size in pixels of an image that can draw inline; undefined: its
   * text shows instead. */
  imageSize?: (src: string) => { width: number; height: number } | undefined
  /** How many times taller than wide a cell is. */
  cellAspect?: number
}

/** Text past this many chars is not shown. */
export const MAX_TEXT_CHARS = 2_000_000
/** A line is cut after this many chars. */
export const MAX_LINE_CHARS = 100_000
/** The preview stops after this many rows. */
export const MAX_ROWS = 50_000
/** Rows of a table body shown; the rest are counted. */
export const MAX_TABLE_ROWS = 1000
/** Rows of one table cell. */
const MAX_CELL_LINES = 20
/** Fenced code blocks of one document that are highlighted; the rest are plain. */
export const MAX_HIGHLIGHTED_FENCES = 100
/** Images drawn inline in one document; the rest show their text. */
export const MAX_INLINE_IMAGES = 24
/** Images of one document that are loaded at all. */
const MAX_IMAGE_REFS = 1000
/** Rows of an inline image. */
export const MAX_IMAGE_ROWS = 24
/** Pixels of a cell, to guess an image's natural size in cells. */
const CELL_PIXEL_WIDTH = 8
/** A column of a table is not made narrower than this to fit. */
const MIN_COLUMN = 3

const BULLETS = ["•", "◦", "▪"]
const QUOTE_BAR = "▎"
const RULE = "─"

const plain = (text: string, role: Role = "text", attrs = 0): Segment => ({ text, role, attrs })

/** markdown-it set up as VS Code's preview sets it up, by settings. */
const engines = new Map<string, MarkdownIt>()

function engine(settings: MarkdownSettings): MarkdownIt {
  const key = `${settings.breaks}${settings.linkify}${settings.typographer}${settings.math}`
  let md = engines.get(key)
  if (md) return md
  md = new MarkdownIt("default", { html: true, linkify: settings.linkify, typographer: settings.typographer, breaks: settings.breaks })
  // As VS Code: a bare domain such as example.com is no link.
  md.linkify.set({ fuzzyLink: false })
  // markdown-it drops file: links; VS Code keeps them. javascript: and the
  // like stay text.
  const validate = md.validateLink.bind(md)
  md.validateLink = (url: string) => /^file:/i.test(url.trim()) || validate(url)
  if (settings.math) md.use(mathPlugin)
  engines.set(key, md)
  return md
}

/** The same URL boundaries as the preview, without formatting the source text. */
export function rawMarkdownLinks(text: string) {
  const md = engine(DEFAULT_MARKDOWN_SETTINGS)
  return (md.linkify.match(text) ?? []).map(({ index, lastIndex, url }) => ({ index, lastIndex, href: md.normalizeLink(url) }))
}

export type ParsedMarkdown = {
  tokens: Token[]
  /** YAML front matter: its text, and the source lines it took. */
  frontMatter: { text: string; lines: number } | null
  settings: MarkdownSettings
  /** The text was cut: it was too long. */
  truncated: boolean
}

/** Front matter: `---` on the first line to a `---` or `...` line. */
function splitFrontMatter(lines: string[]): { text: string; lines: number } | null {
  if (!/^---[ \t]*\r?$/.test(lines[0] ?? "")) return null
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*\r?$/.test(lines[i]!)) return { text: lines.slice(1, i).join("\n"), lines: i + 1 }
  }
  return null
}

/** Parses a document once; `layoutMarkdown` lays it out for a width. */
export function parseMarkdown(source: string, settings: MarkdownSettings): ParsedMarkdown {
  const truncated = source.length > MAX_TEXT_CHARS
  const text = (truncated ? source.slice(0, MAX_TEXT_CHARS) : source).replace(CONTROL, "")
  let lines = text.split("\n")
  if (lines.some((l) => l.length > MAX_LINE_CHARS)) lines = lines.map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l))
  const frontMatter = splitFrontMatter(lines)
  // The front matter's lines stay as blank lines: the other lines keep their numbers.
  const body = frontMatter ? [...new Array<string>(frontMatter.lines).fill(""), ...lines.slice(frontMatter.lines)] : lines
  const tokens = engine(settings).parse(body.join("\n"), {})
  markTasks(tokens)
  return { tokens, frontMatter, settings, truncated }
}

/** Task list items (`- [ ] a`, `- [x] b`): the item gets `meta.task`, and
 * the box leaves its text. */
function markTasks(tokens: Token[]): void {
  for (let i = 0; i + 2 < tokens.length; i++) {
    const item = tokens[i]!
    if (item.type !== "list_item_open" || tokens[i + 1]!.type !== "paragraph_open") continue
    const first = tokens[i + 2]!.children?.[0]
    const m = first?.type === "text" ? /^\[([ xX])\](?:[ \t]|$)/.exec(first.content) : null
    if (!first || !m) continue
    item.meta = { task: m[1] !== " " }
    first.content = first.content.slice(m[0].length)
  }
}

/** The plain text of inline tokens, for slugs and widths. */
function plainText(children: Token[] | null): string {
  let out = ""
  for (const c of children ?? []) {
    if (c.type === "text" || c.type === "text_special" || c.type === "code_inline" || c.type === "math_inline") out += c.content
    else if (c.type === "softbreak" || c.type === "hardbreak") out += " "
    else if (c.type === "image") out += c.content
  }
  return out
}

/** The headings of a document, with their source lines and slugs, for
 * document symbols and links to headings. */
export function markdownHeadings(text: string, settings = DEFAULT_MARKDOWN_SETTINGS): { text: string; level: number; line: number; slug: string }[] {
  const { tokens } = parseMarkdown(text, settings)
  const slugs = new Slugs()
  const out: { text: string; level: number; line: number; slug: string }[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i]!
    if (t.type !== "heading_open") continue
    const heading = plainText(tokens[i + 1]!.children).trim()
    out.push({ text: heading, level: Number(t.tag.slice(1)), line: t.map?.[0] ?? 0, slug: slugs.next(heading) })
  }
  return out
}

/** Parses and lays out in one step. */
export function renderMarkdown(text: string, settings: MarkdownSettings, options: LayoutOptions): PreviewDoc {
  return layoutMarkdown(parseMarkdown(text, settings), options)
}

/** Lays out a parsed document for a pane `options.width` cells wide. */
export function layoutMarkdown(parsed: ParsedMarkdown, options: LayoutOptions): PreviewDoc {
  return new Layout(parsed, options).run()
}

// --- Text width and wrapping ---

const ASCII = /^[\x20-\x7e]*$/

function cells(s: string): number {
  return ASCII.test(s) ? s.length : Bun.stringWidth(s)
}

/** Whether two segments look the same and can be one. */
function same(a: Segment, b: Segment): boolean {
  return a.role === b.role && a.attrs === b.attrs && a.link === b.link && a.syntax === b.syntax && a.imageRef === b.imageRef
}

/** Adds a segment to a row, joined to the last one when they look the same. */
function append(line: Segment[], seg: Segment): void {
  if (!seg.text) return
  const last = line[line.length - 1]
  if (last && same(last, seg)) last.text += seg.text
  else line.push({ ...seg })
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Cuts a text into pieces for rows, never inside a grapheme: what shows as
 * one char, such as an emoji with its variation selector, a ZWJ sequence or
 * a letter with its accents. Printable ASCII is cut by index. A long text is
 * split once, never copied or measured again for each piece. */
class Cutter {
  private at = 0
  private readonly parts: string[] | null

  constructor(private readonly text: string) {
    this.parts = ASCII.test(text) ? null : Array.from(graphemes.segment(text), (g) => g.segment)
  }

  done(): boolean {
    return this.at >= (this.parts ? this.parts.length : this.text.length)
  }

  /** The next piece of at most `room` cells, and its width. When the next
   * grapheme does not fit, the piece is empty; with `force` (the row is
   * empty) it is that grapheme alone. */
  next(room: number, force: boolean): [string, number] {
    const from = this.at
    if (!this.parts) {
      this.at = Math.min(this.text.length, from + Math.max(force ? 1 : 0, room))
      return [this.text.slice(from, this.at), this.at - from]
    }
    let used = 0
    let i = from
    while (i < this.parts.length) {
      const w = Bun.stringWidth(this.parts[i]!)
      if (used + w > room && !(force && i === from)) break
      used += w
      i++
    }
    this.at = i
    return [this.parts.slice(from, i).join(""), used]
  }
}

/** `s` cut to at most `max` cells, at a grapheme's end. */
export function cutToCells(s: string, max: number): string {
  return new Cutter(s).next(max, false)[0]
}

/** Rows of at most `width` cells, broken at white space; a word too long
 * for a row is cut. `null` breaks the row. */
export function wrapRuns(runs: (Segment | null)[], width: number, onWrap?: (row: number, droppedSpace?: boolean) => void): Segment[][] {
  const max = Math.max(1, width)
  const out: Segment[][] = []
  let line: Segment[] = []
  let used = 0
  let word: Segment[] = []
  let wordWidth = 0
  let space: Segment | null = null
  const newLine = () => {
    out.push(line)
    line = []
    used = 0
  }
  const place = () => {
    if (word.length === 0) return
    let gap = used > 0 && space ? 1 : 0
    if (used > 0 && used + gap + wordWidth > max) {
      newLine()
      onWrap?.(out.length, gap > 0)
      gap = 0
    }
    if (gap && space) {
      append(line, { ...space, text: " " })
      used += 1
    }
    if (wordWidth <= max - used) {
      for (const s of word) append(line, s)
      used += wordWidth
    } else {
      for (const s of word) {
        const cut = new Cutter(s.text)
        while (!cut.done()) {
          const [text, w] = cut.next(max - used, used === 0)
          if (!text) {
            newLine()
            onWrap?.(out.length)
            continue
          }
          append(line, { ...s, text })
          used += w
        }
      }
    }
    word = []
    wordWidth = 0
    space = null
  }
  for (const run of runs) {
    if (run === null) {
      place()
      newLine()
      space = null
      continue
    }
    for (const part of run.text.split(/(\s+)/)) {
      if (!part) continue
      if (/^\s+$/.test(part)) {
        place()
        space = run
      } else {
        word.push({ ...run, text: part })
        wordWidth += cells(part)
      }
    }
  }
  place()
  if (line.length > 0) out.push(line)
  return out
}

/** Rows of at most `width` cells, cut anywhere (code). */
function cutRuns(segs: Segment[], width: number): Segment[][] {
  const max = Math.max(1, width)
  const out: Segment[][] = [[]]
  let used = 0
  for (const s of segs) {
    const cut = new Cutter(s.text)
    while (!cut.done()) {
      const [text, w] = cut.next(max - used, used === 0)
      if (!text) {
        out.push([])
        used = 0
        continue
      }
      append(out[out.length - 1]!, { ...s, text })
      used += w
    }
  }
  return out
}

/** Expands tabs to the next multiple of 4 cells. */
function expandTabs(segs: Segment[]): Segment[] {
  let col = 0
  return segs.map((s) => {
    if (!s.text.includes("\t")) {
      col += cells(s.text)
      return s
    }
    let text = ""
    s.text.split("\t").forEach((part, i) => {
      if (i > 0) {
        const n = 4 - (col % 4)
        text += " ".repeat(n)
        col += n
      }
      text += part
      col += cells(part)
    })
    return { ...s, text }
  })
}

function rowWidth(line: Segment[]): number {
  return line.reduce((n, s) => n + cells(s.text), 0)
}

// --- Layout ---

/** A run of inline content: text, a line break, or an image (maybe in a link). */
type Run = { kind: "text"; seg: Segment } | { kind: "break" } | { kind: "image"; src: string; alt: string; link?: number }

/** A container block whose rows start with a prefix: a quote's bar or a
 * list item's bullet. */
type Container = {
  kind: "quote" | "item" | "list"
  /** The prefix of the first row; then `rest`. */
  first: Segment[]
  rest: Segment[]
  width: number
  usedFirst: boolean
  /** A list's next number and its depth among bullet lists. */
  next?: number
  depth?: number
}

class Layout {
  private readonly doc: PreviewDoc
  private readonly width: number
  private readonly stack: Container[] = []
  private needBlank = false
  private full = false
  private readonly slugs = new Slugs()
  private readonly aspect: number

  constructor(
    private readonly parsed: ParsedMarkdown,
    private readonly options: LayoutOptions,
  ) {
    this.width = Math.max(1, Math.floor(options.width))
    this.aspect = options.cellAspect ?? 2
    this.doc = { width: this.width, lines: [], links: [], images: [], imageRefs: [], imageRefRows: [], blocks: [], headings: [], tasks: [], fences: [] }
  }

  run(): PreviewDoc {
    const { tokens, frontMatter, settings } = this.parsed
    if (frontMatter && settings.frontMatter === "show") this.code(frontMatter.text, "yaml", [0, frontMatter.lines], 1, false)
    this.blocks(tokens, 0, tokens.length)
    if (this.parsed.truncated && !this.full) this.note(t("… Only the start of this large file shows."))
    return this.doc
  }

  // --- Rows ---

  /** The width the prefixes take. */
  private indent(): number {
    return this.stack.reduce((n, c) => n + c.width, 0)
  }

  private content(): number {
    return Math.max(1, this.width - this.indent())
  }

  /** The prefixes of the next row, and the quote backgrounds behind it. A
   * blank row does not take a list item's bullet. */
  private prefix(blank: boolean): { segs: Segment[]; fills: Fill[] } {
    const segs: Segment[] = []
    const fills: Fill[] = []
    let col = 0
    for (const c of this.stack) {
      if (c.width === 0) continue
      if (c.kind === "quote") fills.push({ role: "quote", from: col, to: this.width })
      const first = !c.usedFirst && !blank
      for (const s of first ? c.first : c.rest) append(segs, s)
      if (first) c.usedFirst = true
      col += c.width
    }
    return { segs, fills }
  }

  /** Adds a row after the prefixes; `fill` is a background of the block. */
  private emit(content: Segment[], fill?: Fill["role"]): void {
    if (this.full) return
    if (this.doc.lines.length >= MAX_ROWS) {
      this.full = true
      // The note the preview ends with when it stops early.
      this.doc.lines.push({ segments: [plain(t("… The preview stops here: the document is too long."), "dim")], fills: [] })
      return
    }
    const blank = content.length === 0
    const { segs, fills } = this.prefix(blank && !fill)
    const row = this.doc.lines.length
    for (const s of content) {
      append(segs, s)
      const link = s.link === undefined ? undefined : this.doc.links[s.link]
      if (link && link.row < 0) link.row = row
    }
    if (fill) fills.push({ role: fill, from: this.indent(), to: this.width })
    this.doc.lines.push({ segments: segs, fills })
  }

  /** A dim note, wrapped: a translation may be wider than the English. */
  private note(text: string): void {
    for (const line of wrapRuns([plain(text, "dim")], this.content())) this.emit(line)
  }

  /** A blank row between blocks, when one is due. */
  private startBlock(): void {
    if (this.needBlank && this.doc.lines.length > 0) this.emit([])
    this.needBlank = false
  }

  /** Records that source lines `map` became the rows from `row` on. */
  private block(map: [number, number] | null | undefined, row: number): void {
    const rows = this.doc.lines.length - row
    if (!map || rows <= 0 || this.full) return
    this.doc.blocks.push({ start: map[0], end: Math.max(map[1], map[0] + 1), row, rows })
  }

  // --- Containers ---

  private push(container: Container): void {
    // Prefixes never leave the text less than half the pane (or 16 cells).
    const room = this.width - Math.min(16, Math.max(1, Math.floor(this.width / 2)))
    if (this.indent() + container.width > room) {
      container.width = 0
      container.first = []
      container.rest = []
    }
    this.stack.push(container)
  }

  private insideItem(): boolean {
    return this.stack.some((c) => c.kind === "item")
  }

  // --- Blocks ---

  /** Lays out the tokens `from` to `to`. */
  private blocks(tokens: Token[], from: number, to: number): void {
    for (let i = from; i < to && !this.full; i++) {
      const t = tokens[i]!
      switch (t.type) {
        case "paragraph_open": {
          this.startBlock()
          const row = this.doc.lines.length
          this.inline(this.runs(tokens[i + 1]?.children ?? null, "text", 0))
          this.block(t.map as [number, number] | null, row)
          if (!t.hidden) this.needBlank = true
          i += 2
          break
        }
        case "heading_open": {
          this.startBlock()
          const row = this.doc.lines.length
          const children = tokens[i + 1]?.children ?? null
          this.inline(this.runs(children, "heading", TextAttributes.BOLD))
          if (t.tag === "h1" || t.tag === "h2") this.emit([plain(RULE.repeat(this.content()), "separator")])
          const text = plainText(children).trim()
          this.doc.headings.push({ text, slug: this.slugs.next(text), level: Number(t.tag.slice(1)), line: t.map?.[0] ?? 0, row })
          this.block(t.map as [number, number] | null, row)
          this.needBlank = true
          i += 2
          break
        }
        case "fence":
        case "code_block": {
          const language = t.type === "fence" ? t.info.trim().split(/\s+/)[0]! : ""
          // A fence's code starts on the line after the fence.
          this.code(t.content, language, t.map as [number, number] | null, t.type === "fence" ? 1 : 0, true)
          break
        }
        case "math_block": {
          this.startBlock()
          const row = this.doc.lines.length
          for (const line of t.content.split("\n")) {
            for (const wrapped of cutRuns([plain(line, "math", TextAttributes.ITALIC)], this.content() - 2)) this.emit([plain("  "), ...wrapped])
          }
          this.block(t.map as [number, number] | null, row)
          this.needBlank = true
          break
        }
        case "hr": {
          this.startBlock()
          const row = this.doc.lines.length
          this.emit([plain(RULE.repeat(this.content()), "separator")])
          this.block(t.map as [number, number] | null, row)
          this.needBlank = true
          break
        }
        case "html_block":
          this.htmlBlock(t)
          break
        case "blockquote_open":
          this.startBlock()
          this.push({ kind: "quote", first: [plain(QUOTE_BAR, "quoteBar"), plain(" ")], rest: [plain(QUOTE_BAR, "quoteBar"), plain(" ")], width: 2, usedFirst: false })
          break
        case "blockquote_close":
          this.stack.pop()
          this.needBlank = true
          break
        case "bullet_list_open":
        case "ordered_list_open": {
          this.startBlock()
          const depth = this.stack.filter((c) => c.kind === "list" && c.next === undefined).length
          const start = Number(t.attrGet("start") ?? 1)
          this.stack.push({ kind: "list", first: [], rest: [], width: 0, usedFirst: true, next: t.type === "ordered_list_open" ? start : undefined, depth })
          break
        }
        case "bullet_list_close":
        case "ordered_list_close":
          this.stack.pop()
          if (!this.insideItem()) this.needBlank = true
          break
        case "list_item_open": {
          this.startBlock()
          const list = this.stack[this.stack.length - 1]
          const task = (t.meta as { task?: boolean } | null)?.task
          // As CommonMark: an ordered list counts up from its first number,
          // whatever the other items say. A task keeps its number.
          const number = list?.next !== undefined ? `${list.next}${t.markup || "."}` : null
          const box = task === undefined ? null : task ? "[x]" : "[ ]"
          const marker = plain(number && box ? `${number} ${box}` : (box ?? number ?? BULLETS[(list?.depth ?? 0) % BULLETS.length]!), "bullet")
          if (task !== undefined && !this.full) {
            const col = this.indent() + (number ? cells(number) + 1 : 0)
            this.doc.tasks.push({ done: task, line: t.map?.[0] ?? 0, row: this.doc.lines.length, col })
          }
          if (list?.next !== undefined) list.next++
          const width = cells(marker.text) + 1
          this.push({ kind: "item", first: [marker, plain(" ")], rest: [plain(" ".repeat(width))], width, usedFirst: false })
          break
        }
        case "list_item_close":
          this.stack.pop()
          break
        case "table_open": {
          let close = i + 1
          while (close < to && tokens[close]!.type !== "table_close") close++
          this.table(tokens, i, close)
          i = close
          break
        }
        case "inline":
          this.startBlock()
          this.inline(this.runs(t.children, "text", 0))
          this.needBlank = true
          break
      }
    }
  }

  /** A code block: its lines with a background, highlighted when the
   * highlighter knows the language; long lines wrap. */
  private code(content: string, language: string, map: [number, number] | null, skip: number, highlight: boolean): void {
    this.startBlock()
    const lines = content.replace(/\n$/, "").split("\n")
    const highlighted = language !== "" && highlight && this.doc.fences.length < MAX_HIGHLIGHTED_FENCES
    const row = this.doc.lines.length
    // Markdown accepts a missing closing delimiter. Do not lay out a graph
    // on every partial streaming update or while its source is being typed.
    const diagram = highlighted && language.toLowerCase() === "mermaid" && map &&
      map[1] - map[0] === lines.length + 2 && diagramSource(content)
    if (diagram && this.options.imageSize && this.doc.imageRefs.length < MAX_IMAGE_REFS) {
      const src = MERMAID + content
      this.doc.imageRefs.push(src)
      this.doc.imageRefRows.push(row)
      const size = this.imageCells(src)
      if (size) {
        for (let r = 0; r < size.rows; r++) this.emit([])
        if (!this.full) this.doc.images.push({ src, alt: "Mermaid", row, col: this.indent(), ...size })
        this.block(map, row)
        this.needBlank = true
        return
      }
    }
    const inner = Math.max(1, this.content() - 2)
    if (diagram && this.options.textDiagrams && this.doc.fences.length < 4) {
      const layout = mermaidRows(content, inner)
      if (layout) {
        for (const line of layout) this.emit([plain(" " + line, "codeBlock")], "codeBlock")
        this.doc.fences.push({ language, code: content })
        this.block(map, row)
        this.needBlank = true
        return
      }
    }
    const spans = highlighted && !diagram ? this.options.highlight?.(language, content) : undefined
    lines.forEach((text, n) => {
      const row = this.doc.lines.length
      for (const wrapped of cutRuns(expandTabs(this.styled(text, spans?.[n])), inner)) {
        if (this.doc.lines.length > row) this.options.onWrap?.(this.doc.lines.length)
        this.emit([plain(" ", "codeBlock"), ...wrapped], "codeBlock")
      }
      if (map) this.block([map[0] + skip + n, map[0] + skip + n + 1], row)
    })
    if (highlighted) {
      const fence = { language, code: content, row }
      this.doc.fences.push(diagram ? { ...fence, diagram: { row, rows: this.doc.lines.length - row } } : fence)
    }
    this.needBlank = true
  }

  /** A line of code as segments of its highlight styles. */
  private styled(text: string, spans: StyleSpan[] | undefined): Segment[] {
    if (!spans || spans.length === 0) return [plain(text, "codeBlock")]
    const chars = [...text]
    const out: Segment[] = []
    let at = 0
    for (const span of [...spans].sort((a, b) => a.start - b.start)) {
      const start = Math.max(at, Math.min(span.start, chars.length))
      const end = Math.min(span.end, chars.length)
      if (start > at) out.push(plain(chars.slice(at, start).join(""), "codeBlock"))
      if (end > start) out.push({ ...plain(chars.slice(start, end).join(""), "codeBlock"), syntax: span.style })
      at = Math.max(at, end)
    }
    if (at < chars.length) out.push(plain(chars.slice(at).join(""), "codeBlock"))
    return out
  }

  /** Raw HTML: its text and images. */
  private htmlBlock(t: Token): void {
    const pieces = htmlPieces(t.content)
    if (pieces.length === 0) return
    this.startBlock()
    const row = this.doc.lines.length
    const runs: Run[] = []
    for (const piece of pieces) {
      if (piece.kind === "image") runs.push({ kind: "image", src: piece.src, alt: piece.alt }, { kind: "break" })
      else for (const r of piece.runs) runs.push(...this.htmlRun(r, "text", 0))
    }
    this.inline(runs)
    this.block(t.map as [number, number] | null, row)
    this.needBlank = true
  }

  private htmlRun(r: HtmlRun, role: Role, base: number): Run[] {
    if (r.text === "\n") return [{ kind: "break" }]
    let attrs = base
    if (r.bold) attrs |= TextAttributes.BOLD
    if (r.italic) attrs |= TextAttributes.ITALIC
    if (r.strike) attrs |= TextAttributes.STRIKETHROUGH
    const link = r.href !== undefined ? this.link(r.href) : undefined
    const seg: Segment = { text: r.text, role: link !== undefined ? "link" : r.code ? "code" : role, attrs }
    if (link !== undefined) seg.link = link
    return [{ kind: "text", seg }]
  }

  private link(href: string): number {
    this.doc.links.push({ href, row: -1 })
    return this.doc.links.length - 1
  }

  /** The runs of inline tokens in the look of `role`. */
  private runs(children: Token[] | null, role: Role, base: number): Run[] {
    const out: Run[] = []
    const count = { bold: 0, italic: 0, strike: 0 }
    let link: number | undefined
    const attrs = () =>
      base |
      (count.bold > 0 ? TextAttributes.BOLD : 0) |
      (count.italic > 0 ? TextAttributes.ITALIC : 0) |
      (count.strike > 0 ? TextAttributes.STRIKETHROUGH : 0)
    const text = (s: string, r: Role = link !== undefined ? "link" : role, extra = 0) => {
      // markdown-it decodes the percent escapes of a link's text, such as
      // linkify's: control characters they give are dropped.
      const seg: Segment = { text: printable(s), role: r, attrs: attrs() | extra }
      if (link !== undefined) seg.link = link
      else if (r === "code") {
        const href = this.options.inlineCodeLink?.(seg.text)
        if (href) seg.link = this.link(href)
      }
      out.push({ kind: "text", seg })
    }
    for (const c of children ?? []) {
      switch (c.type) {
        case "text":
        case "text_special":
          text(c.content)
          break
        case "code_inline":
          text(c.content, "code")
          break
        case "math_inline":
          text(c.content, "math", TextAttributes.ITALIC)
          break
        case "softbreak":
          if (this.parsed.settings.breaks) out.push({ kind: "break" })
          else text(" ")
          break
        case "hardbreak":
          out.push({ kind: "break" })
          break
        case "strong_open":
        case "strong_close":
          count.bold += c.nesting
          break
        case "em_open":
        case "em_close":
          count.italic += c.nesting
          break
        case "s_open":
        case "s_close":
          count.strike += c.nesting
          break
        case "link_open":
          link = this.link(c.attrGet("href") ?? "")
          break
        case "link_close":
          link = undefined
          break
        case "image":
          out.push({ kind: "image", src: c.attrGet("src") ?? "", alt: plainText(c.children), link })
          break
        case "html_inline": {
          const tag = inlineTag(c.content)
          if (tag.kind === "break") out.push({ kind: "break" })
          else if (tag.kind === "image") out.push({ kind: "image", src: tag.src, alt: tag.alt, link })
          else if (tag.kind === "link") link = this.link(tag.href)
          else if (tag.kind === "linkEnd") link = undefined
          else if (tag.kind === "style") {
            const step = tag.on ? 1 : -1
            if (tag.style === "bold") count.bold = Math.max(0, count.bold + step)
            if (tag.style === "italic") count.italic = Math.max(0, count.italic + step)
            if (tag.style === "strike") count.strike = Math.max(0, count.strike + step)
          }
          break
        }
      }
    }
    return out
  }

  /** The size in cells of an image that draws inline, or null. */
  private imageCells(src: string): { cols: number; rows: number } | null {
    if (this.doc.images.length >= MAX_INLINE_IMAGES) return null
    const px = this.options.imageSize?.(src)
    if (!px || px.width <= 0 || px.height <= 0) return null
    const room = this.content()
    const ratio = px.height / px.width / this.aspect
    let cols = Math.min(room, Math.max(1, Math.ceil(px.width / CELL_PIXEL_WIDTH)))
    let rows = Math.max(1, Math.round(cols * ratio))
    if (rows > MAX_IMAGE_ROWS) {
      rows = MAX_IMAGE_ROWS
      cols = Math.min(room, Math.max(1, Math.round(rows / ratio)))
    }
    return { cols, rows }
  }

  /** Lays out inline runs: wrapped text, and images on rows of their own. */
  private inline(runs: Run[]): void {
    let pending: (Segment | null)[] = []
    const flush = () => {
      const { onWrap } = this.options
      const first = this.doc.lines.length
      for (const line of wrapRuns(pending, this.content(), onWrap && ((row, space) => onWrap(first + row, space)))) this.emit(line)
      pending = []
    }
    for (const run of runs) {
      if (run.kind === "text") pending.push(run.seg)
      else if (run.kind === "break") pending.push(null)
      else {
        const imageRef = this.doc.imageRefs.length
        if (imageRef < MAX_IMAGE_REFS) {
          this.doc.imageRefs.push(run.src)
          this.doc.imageRefRows.push(this.doc.lines.length)
        }
        const size = this.imageCells(run.src)
        if (!size) {
          const seg = plain(imageText(run.alt, run.src), run.link === undefined ? "image" : "link")
          if (imageRef < MAX_IMAGE_REFS) seg.imageRef = imageRef
          if (run.link !== undefined) seg.link = run.link
          pending.push(seg)
          continue
        }
        // A break that ends the text before the image is the image's row break.
        if (pending[pending.length - 1] === null) pending.pop()
        flush()
        const row = this.doc.lines.length
        for (let r = 0; r < size.rows; r++) this.emit([])
        if (!this.full) this.doc.images.push({ src: run.src, alt: run.alt, row, col: this.indent(), cols: size.cols, rows: size.rows })
      }
    }
    if (pending[pending.length - 1] === null) pending.pop()
    flush()
  }

  // --- Tables ---

  private table(tokens: Token[], open: number, close: number): void {
    type Cell = { runs: Run[]; align: string }
    type Row = { cells: Cell[]; header: boolean; map: [number, number] | null }
    const rows: Row[] = []
    let header = false
    let skipped = 0
    for (let i = open; i < close; i++) {
      const t = tokens[i]!
      if (t.type === "thead_open") header = true
      else if (t.type === "thead_close") header = false
      else if (t.type === "tr_open") {
        if (!header && rows.filter((r) => !r.header).length >= MAX_TABLE_ROWS) {
          skipped++
          continue
        }
        rows.push({ cells: [], header, map: t.map as [number, number] | null })
      } else if ((t.type === "th_open" || t.type === "td_open") && rows.length > 0 && !(skipped > 0 && t.type === "td_open")) {
        const style = t.attrGet("style") ?? ""
        const align = /text-align:(\w+)/.exec(style)?.[1] ?? "left"
        rows[rows.length - 1]!.cells.push({ runs: this.runs(tokens[i + 1]?.children ?? null, "text", header ? TextAttributes.BOLD : 0), align })
      }
    }
    if (rows.length === 0) return
    this.startBlock()
    const width = this.content()
    const total = Math.max(...rows.map((r) => r.cells.length))
    const text = (runs: Run[]) => runs.flatMap((r) => (r.kind === "text" ? [r.seg] : r.kind === "break" ? [null] : [plain(r.alt ? `[image: ${r.alt}]` : "[image]", "image")]))
    const natural = Array.from({ length: total }, (_, c) =>
      Math.max(1, ...rows.map((r) => Math.max(0, ...wrapRuns(text(r.cells[c]?.runs ?? []), 1_000_000).map(rowWidth)))),
    )
    // As many columns as fit at their least width; the rest are cut, and a
    // column of … says so.
    const least = natural.map((n) => Math.min(n, MIN_COLUMN))
    let shown = total
    const cost = (n: number) => 1 + least.slice(0, n).reduce((s, w) => s + w + 3, 0) + (n < total ? 4 : 0)
    while (shown > 1 && cost(shown) > width) shown--
    const cutOff = shown < total
    const room = width - 1 - 3 * shown - (cutOff ? 4 : 0)
    if (room < shown) {
      // Not even one cell per column: each row as a line of text.
      const row = this.doc.lines.length
      for (const r of rows) for (const line of wrapRuns(r.cells.flatMap((c, i) => [...(i > 0 ? [plain(" | ", "border")] : []), ...text(c.runs)]), width)) this.emit(line)
      this.block(rows[0]!.map, row)
      this.needBlank = true
      return
    }
    const widths = fairWidths(natural.slice(0, shown), room)
    const border = (left: string, mid: string, right: string) =>
      this.emit([plain(left + widths.map((w) => RULE.repeat(w + 2)).join(mid) + (cutOff ? `${mid}───` : "") + right, "border")])
    const grid = (r: Row) =>
      widths.map((w, c) => {
        const lines = wrapRuns(text(r.cells[c]?.runs ?? []), w)
        return lines.length > MAX_CELL_LINES ? [...lines.slice(0, MAX_CELL_LINES - 1), [plain("…", "dim")]] : lines
      })
    const laid = rows.map((r) => ({ row: r, cells: grid(r) }))
    const ruled = laid.some((l) => !l.row.header && Math.max(1, ...l.cells.map((c) => c.length)) > 1)
    border("┌", "┬", "┐")
    laid.forEach((l, n) => {
      const start = this.doc.lines.length
      const height = Math.max(1, ...l.cells.map((c) => c.length))
      for (let k = 0; k < height; k++) {
        const segs: Segment[] = [plain("│", "border")]
        widths.forEach((w, c) => {
          const line = l.cells[c]?.[k] ?? []
          const pad = Math.max(0, w - rowWidth(line))
          const align = l.row.cells[c]?.align ?? "left"
          const left = align === "right" ? pad : align === "center" ? Math.floor(pad / 2) : 0
          segs.push(plain(` ${" ".repeat(left)}`), ...line, plain(`${" ".repeat(pad - left)} `), plain("│", "border"))
        })
        if (cutOff) segs.push(plain(k === 0 ? " … " : "   ", "dim"), plain("│", "border"))
        this.emit(segs)
      }
      this.block(l.row.map, start)
      const next = laid[n + 1]
      if (next && (l.row.header !== next.row.header || ruled)) border("├", "┼", "┤")
    })
    border("└", "┴", "┘")
    if (skipped > 0) this.note(plural(skipped, t("… {0} more row", skipped), t("… {0} more rows", skipped)))
    this.needBlank = true
  }
}

/** Chars of an image's target shown in its text. */
const MAX_SHOWN_TARGET = 80

/** The text of an image that does not draw: its alt text and where it is
 * from. A data: URI is no place to show; a long target is cut. */
function imageText(alt: string, src: string): string {
  const label = alt.trim() ? t("[image: {0}]", alt.trim()) : t("[image]")
  const target = src.trim()
  if (!target || /^data:/i.test(target)) return label
  return `${label} ${target.length > MAX_SHOWN_TARGET ? `${target.slice(0, MAX_SHOWN_TARGET - 1)}…` : target}`
}

/** Column widths that fill `room` cells: narrow columns keep their natural
 * width, the wide ones share the rest evenly. */
function fairWidths(natural: number[], room: number): number[] {
  if (natural.reduce((s, n) => s + n, 0) <= room) return natural
  const widths = natural.map(() => 0)
  let left = room
  let open = natural.map((_, i) => i)
  for (;;) {
    const share = Math.floor(left / open.length)
    const small = open.filter((i) => natural[i]! <= share)
    if (small.length === 0) {
      open.forEach((i, k) => (widths[i] = Math.max(1, share + (k < left - share * open.length ? 1 : 0))))
      return widths
    }
    for (const i of small) {
      widths[i] = natural[i]!
      left -= natural[i]!
    }
    open = open.filter((i) => !small.includes(i))
    if (open.length === 0) return widths
  }
}

// --- The scroll map ---

/** The last block that starts at or before `value` by `key`. */
function lastAtOrBefore(blocks: ScrollBlock[], value: number, key: (b: ScrollBlock) => number): number {
  let lo = 0
  let hi = blocks.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (key(blocks[mid]!) <= value) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/** The preview row of a 0-based source line. A line between blocks goes to
 * the next block. */
export function rowForLine(doc: PreviewDoc, line: number): number {
  const blocks = doc.blocks
  if (blocks.length === 0) return 0
  const i = lastAtOrBefore(blocks, line, (b) => b.start)
  if (i < 0) return blocks[0]!.row
  const b = blocks[i]!
  if (line < b.end) return b.row + Math.floor(((line - b.start) * b.rows) / (b.end - b.start))
  const next = blocks[i + 1]
  return next ? next.row : b.row + b.rows - 1
}

/** The 0-based source line of a preview row. */
export function lineForRow(doc: PreviewDoc, row: number): number {
  const blocks = doc.blocks
  if (blocks.length === 0) return 0
  const i = lastAtOrBefore(blocks, row, (b) => b.row)
  if (i < 0) return blocks[0]!.start
  const b = blocks[i]!
  if (row < b.row + b.rows) return b.start + Math.floor(((row - b.row) * (b.end - b.start)) / b.rows)
  const next = blocks[i + 1]
  return next ? next.start : b.end - 1
}

/** The block a source line is in, for marking the editor's line. */
export function blockAtLine(doc: PreviewDoc, line: number): ScrollBlock | null {
  const i = lastAtOrBefore(doc.blocks, line, (b) => b.start)
  const b = i < 0 ? undefined : doc.blocks[i]
  return b && line < b.end ? b : null
}
