// A Markdown preview: the model (the text, its layout for the pane, the
// scroll and the focused link) and the view that draws it, with local
// images through Kitty graphics or Sixel where the terminal has them.

import { ImageRenderable, NativeImage, Renderable, TextAttributes, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { StyleSpan } from "@vstui/protocol"
import { basename } from "node:path"
import { fill } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import { slugMatches } from "./markdown-links"
import { MERMAID } from "./mermaid"
import {
  blockAtLine,
  cutToCells,
  layoutMarkdown,
  lineForRow,
  parseMarkdown,
  rowForLine,
  type MarkdownSettings,
  type ParsedMarkdown,
  type PreviewDoc,
  type PreviewImage,
  type Role,
  type Segment,
  wrapRuns,
} from "./markdown-render"
import { color, currentTheme, styleAttributes, styleColor, theme } from "./theme"

/** What a preview's layout takes from outside: the settings, code
 * highlighting and local images, once they are known. */
export type PreviewSources = {
  settings: () => MarkdownSettings
  highlight?: (language: string, code: string) => StyleSpan[][] | undefined
  textDiagrams?: () => boolean
  /** The size in pixels of an image that can draw inline. */
  imageSize?: (src: string) => { width: number; height: number } | undefined
  /** The decoded image to draw for a `src`. */
  image?: (src: string) => NativeImage | undefined
  cellAspect?: () => number
}

/** What a key in the preview asks for. */
export type PreviewIntent = { kind: "scrolled" } | { kind: "follow"; link: number; ctrl: boolean }

const EMPTY: PreviewDoc = { width: 1, lines: [], links: [], images: [], imageRefs: [], imageRefRows: [], blocks: [], headings: [], tasks: [], fences: [] }

let nextId = 1

export class MarkdownPreview {
  readonly id = nextId++
  /** The text shown, and the buffer version it is of; -1 when it was read
   * from the file. Null until read. */
  text: string | null = null
  version = -1
  /** Why the text could not be read. */
  error: string | null = null
  doc: PreviewDoc = EMPTY
  /** The view's text area in cells; the layout is for `width`. */
  width = 0
  height = 1
  /** The first row shown. */
  scroll = 0
  /** The link Tab moved to; -1 for none. */
  focusedLink = -1
  /** The 0-based source line of the editor's cursor, for
   * `markdown.preview.markEditorSelection`; -1 for none. */
  cursorLine = -1
  /** The editor's top line last seen, and the one the preview scrolled
   * it to: that scroll does not scroll the preview back. */
  editorTop = -1
  expectTop: number | null = null
  /** Where to go once the text is read: a heading, or a source line. */
  pendingFragment: string | null = null
  pendingLine: number | null = null
  private parsed: ParsedMarkdown | null = null

  constructor(
    /** The Markdown file shown. */
    public resource: string,
    /** A locked preview keeps its file; an unlocked one follows the active Markdown editor. */
    public locked: boolean,
    readonly sources: PreviewSources,
  ) {}

  /** VS Code's titles: `Preview a.md`, and `[Preview] a.md` when locked. */
  title(): string {
    const name = basename(this.resource)
    return this.locked ? t("[Preview] {0}", name) : t("Preview {0}", name)
  }

  /** Shows a new text; the scroll stays where it was. */
  setText(text: string, version: number): void {
    this.text = text
    this.version = version
    this.error = null
    this.parse()
  }

  /** Parses the text again, with new settings. */
  parse(): void {
    this.parsed = this.text === null ? null : parseMarkdown(this.text, this.sources.settings())
    this.relayout()
  }

  /** Lays the parse out again: for a new width, highlighting or image. */
  relayout(): void {
    // Not laid out before the view has a size.
    if (this.width <= 0) return
    this.doc = this.parsed
      ? layoutMarkdown(this.parsed, {
          width: Math.max(1, this.width),
          highlight: this.sources.highlight,
          textDiagrams: this.sources.textDiagrams?.(),
          imageSize: this.sources.imageSize,
          cellAspect: this.sources.cellAspect?.(),
        })
      : EMPTY
    if (this.focusedLink >= this.doc.links.length) this.focusedLink = -1
    this.scrollTo(this.scroll)
    if (this.parsed) this.applyPending()
  }

  /** Goes where a link or an opening asked, now that the text is here. */
  private applyPending(): void {
    if (this.pendingFragment !== null) {
      this.revealFragment(this.pendingFragment)
      this.pendingFragment = null
    }
    if (this.pendingLine !== null) {
      this.revealLine(this.pendingLine)
      this.pendingLine = null
    }
  }

  /** The view's new size; true when the layout changed. */
  resize(width: number, height: number): boolean {
    this.height = Math.max(1, height)
    const changed = width !== this.width
    this.width = width
    if (changed) this.relayout()
    else this.scrollTo(this.scroll)
    return changed
  }

  maxScroll(): number {
    return Math.max(0, this.doc.lines.length - this.height)
  }

  /** Scrolls to a row; true when the scroll changed. */
  scrollTo(row: number): boolean {
    const next = Math.max(0, Math.min(Math.floor(row), this.maxScroll()))
    const changed = next !== this.scroll
    this.scroll = next
    return changed
  }

  /** The source line at the top of the view. */
  topLine(): number {
    return lineForRow(this.doc, this.scroll)
  }

  /** Scrolls a source line to the top. */
  revealLine(line: number): boolean {
    return this.scrollTo(rowForLine(this.doc, line))
  }

  /** Scrolls to the heading a `#fragment` names; false when none does. */
  revealFragment(fragment: string): boolean {
    const heading = this.doc.headings.find((h) => slugMatches(h.slug, fragment))
    if (!heading) return false
    this.scrollTo(heading.row)
    return true
  }

  /** The link at a cell of the view (row from the top, column in the text). */
  linkAt(row: number, col: number): number {
    const line = this.doc.lines[this.scroll + row]
    let x = 0
    for (const s of line?.segments ?? []) {
      const w = Bun.stringWidth(s.text)
      if (col >= x && col < x + w) return s.link ?? -1
      x += w
    }
    return -1
  }

  /** The rows of the block of the editor's line. */
  markedRows(): { from: number; to: number } | null {
    if (this.cursorLine < 0) return null
    const block = blockAtLine(this.doc, this.cursorLine)
    return block ? { from: block.row, to: block.row + block.rows } : null
  }

  /** The links that show, in order. */
  private shownLinks(): number[] {
    return this.doc.links.flatMap((l, i) => (l.row >= 0 ? [i] : []))
  }

  /** Moves the focus to the next (or previous) link, and scrolls to it. */
  private moveLink(step: number): void {
    const links = this.shownLinks()
    if (links.length === 0) return
    const at = links.indexOf(this.focusedLink)
    const next = at < 0 ? (step > 0 ? 0 : links.length - 1) : (at + step + links.length) % links.length
    this.focusedLink = links[next]!
    const row = this.doc.links[this.focusedLink]!.row
    if (row < this.scroll) this.scrollTo(row)
    else if (row >= this.scroll + this.height) this.scrollTo(row - this.height + 1)
  }

  /** A key while the preview has the focus. */
  key(k: KeyInput): PreviewIntent | null {
    if (k.ctrl || k.meta || k.option) return null
    const page = Math.max(1, this.height - 1)
    const scrolled = (changed: boolean): PreviewIntent | null => (changed ? { kind: "scrolled" } : null)
    switch (k.name) {
      case "up":
        return scrolled(this.scrollTo(this.scroll - 1))
      case "down":
        return scrolled(this.scrollTo(this.scroll + 1))
      case "pageup":
        return scrolled(this.scrollTo(this.scroll - page))
      case "pagedown":
      case "space":
        return scrolled(this.scrollTo(this.scroll + page))
      case "home":
        return scrolled(this.scrollTo(0))
      case "end":
        return scrolled(this.scrollTo(this.maxScroll()))
      case "tab": {
        const before = this.scroll
        this.moveLink(k.shift ? -1 : 1)
        return scrolled(before !== this.scroll)
      }
      case "return":
      case "enter":
        return this.focusedLink >= 0 ? { kind: "follow", link: this.focusedLink, ctrl: false } : null
    }
    return null
  }
}

export type PreviewEvents = {
  /** Return false to hide inline images while the outline replaces the document. */
  drawDocument?: (buf: OptimizedBuffer, preview: MarkdownPreview, columns: number) => boolean | void
  /** A click at a cell of the text (row from the top of the view). */
  click: (row: number, col: number, ctrl: boolean) => void
  /** A second click on a row soon after the first, at a column of the text. */
  doubleClick: (row: number, col: number) => void
  scroll: (lines: number) => void
  /** The text area changed size, in cells. */
  resize: (width: number, height: number) => void
}

/** Two clicks this close in time are a double click. */
export const DOUBLE_CLICK_MS = 500

/** The WCAG luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** `#rrggbb` of `top` at `alpha` over `bottom`. */
function blend(top: string, bottom: string, alpha: number): string {
  const channel = (i: number) => {
    const [t, b] = [parseInt(top.slice(i, i + 2), 16), parseInt(bottom.slice(i, i + 2), 16)]
    return Math.round(b + (t - b) * alpha)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${channel(1)}${channel(3)}${channel(5)}`
}

/** textSeparator.foreground, for rules and table borders. A terminal draws
 * them as rows of line chars, not hairlines: a color the eye cannot tell
 * from the background (Dark Modern's #21262D on #1F1F1F) gives way to VS
 * Code's default for the theme's kind, 18% white or black over it. */
function separatorColor(): string {
  const [a, b] = [luminance(theme.textSeparator), luminance(theme.bg)]
  if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 1.5) return theme.textSeparator
  return blend(currentTheme().type === "light" ? "#000000" : "#ffffff", theme.bg, 0x2e / 255)
}

/** The colors and look of a segment. */
function look(s: Segment, focused: boolean, fallbackBg: RGBA): { fg: RGBA; bg: RGBA; attrs: number } {
  const base = { bg: fallbackBg, attrs: s.attrs }
  const fg = (hex: string) => color(hex)
  switch (s.role as Role) {
    case "heading":
      return { ...base, fg: styleColor("markup.heading"), attrs: s.attrs | TextAttributes.BOLD }
    case "link":
      return focused
        ? { fg: fg(theme.textLinkActive), bg: color(theme.selection), attrs: s.attrs | TextAttributes.UNDERLINE }
        : { ...base, fg: fg(theme.textLink) }
    case "code":
      return { ...base, fg: fg(theme.textPreformatFg), bg: color(theme.textPreformatBg) }
    case "codeBlock":
      return s.syntax ? { ...base, fg: styleColor(s.syntax), attrs: s.attrs | styleAttributes(s.syntax) } : { ...base, fg: fg(theme.fg) }
    case "quoteBar":
      return { ...base, fg: fg(theme.textBlockQuoteBorder) }
    case "separator":
    case "border":
      return { ...base, fg: fg(separatorColor()) }
    case "math":
      return { ...base, fg: fg(theme.textPreformatFg) }
    case "image":
    case "dim":
      return { ...base, fg: fg(theme.dim) }
    case "bullet":
    case "text":
      return { ...base, fg: fg(theme.fg) }
  }
}

/** An image drawn in the view, and what it shows now. */
type Placed = { view: ImageRenderable; key: string }

export class PreviewView extends Renderable {
  preview: MarkdownPreview | null = null
  hasFocus = false
  private reported = { width: -1, height: -1 }
  /** The last press that may start a double click, and what showed then. */
  private lastClick: { at: number; row: number; preview: MarkdownPreview; resource: string; text: string | null; scroll: number; onLink: boolean } | null = null
  /** Image views by their place in the document's image list. */
  private readonly placed: Placed[] = []
  private enlarged?: { preview: number; src: string }
  /** An image view that never shows: it tells whether the terminal draws images. */
  private readonly probe: ImageRenderable

  constructor(
    ctx: RenderContext,
    private readonly events: PreviewEvents,
  ) {
    super(ctx, { flexGrow: 1, width: "100%" })
    this.probe = new ImageRenderable(ctx, { position: "absolute", left: 0, top: 0, width: 1, height: 1 })
    this.add(this.probe)
    this.onMouseDown = (e) => {
      const p = this.preview
      if (e.button !== 0 || !p) return
      if (this.closeZoom()) return
      const row = e.y - this.y
      const col = e.x - this.x - 1
      const diagram = p.doc.images.find((img, i) => img.src.startsWith(MERMAID) && this.placed[i]?.view.source &&
        row + p.scroll >= img.row && row + p.scroll < img.row + img.rows && col >= img.col && col < img.col + img.cols)
      if (diagram) {
        this.forgetPress()
        this.enlarged = { preview: p.id, src: diagram.src }
        this.requestRender()
        return
      }
      const now = Date.now()
      const first = this.lastClick
      this.lastClick = null
      if (first && first.row === row && now - first.at < DOUBLE_CLICK_MS) {
        // The second press of a double click is no click of its own. After a
        // press that followed a link, or once the press changed what shows,
        // it does nothing.
        const same = first.preview === p && first.resource === p.resource && first.text === p.text && first.scroll === p.scroll
        if (same && !first.onLink) this.events.doubleClick(row, col)
        return
      }
      this.lastClick = { at: now, row, preview: p, resource: p.resource, text: p.text, scroll: p.scroll, onLink: p.linkAt(row, col) >= 0 }
      this.events.click(row, col, e.modifiers.ctrl)
    }
    this.onMouseScroll = (e) => {
      if (this.enlarged) return
      const dir = e.scroll?.direction
      if (dir === "up" || dir === "down") this.events.scroll(dir === "up" ? -3 : 3)
    }
  }

  get zoomed(): boolean { return !!this.enlarged }

  closeZoom(): boolean {
    if (!this.enlarged) return false
    this.enlarged = undefined
    this.requestRender()
    return true
  }

  /** The next press starts no double click with the last one. */
  forgetPress(): void {
    this.lastClick = null
  }

  /** Whether the terminal draws images (Kitty graphics or Sixel). */
  imagesEnabled(): boolean {
    return this.probe.effectiveProtocol !== "blocks"
  }

  /** How many times taller than wide a cell is. */
  cellAspect(): number {
    return this.probe.cellAspectRatio
  }

  /** The text area: a margin each side, the left one for the editor's line mark. */
  textArea(): { width: number; height: number } {
    return { width: Math.max(1, this.width - 2), height: Math.max(1, this.height) }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const area = this.textArea()
    if (area.width !== this.reported.width || area.height !== this.reported.height) {
      this.reported = area
      queueMicrotask(() => this.events.resize(area.width, area.height))
    }
    const p = this.preview
    if (this.enlarged && (p?.id !== this.enlarged.preview || !this.imagesEnabled() ||
      !p.doc.images.some(img => img.src === this.enlarged?.src))) this.closeZoom()
    if (p && !p.error && this.events.drawDocument) {
      const drawImages = this.events.drawDocument(buf, p, area.width)
      return this.placeImages(drawImages === false ? null : p)
    }
    const bg = color(theme.bg)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    if (!p || this.enlarged) return this.placeImages(p)
    if (p.error) {
      // Wrapped, so the cause at its end shows too.
      const rows = wrapRuns([{ text: p.error, role: "text", attrs: 0 }], area.width).slice(0, this.height)
      rows.forEach((row, r) => buf.drawText(row.map((s) => s.text).join(""), this.x + 1, this.y + r, color(theme.error), bg))
      return this.placeImages(null)
    }
    const x0 = this.x + 1
    const marked = p.markedRows()
    for (let r = 0; r < this.height; r++) {
      const row = p.scroll + r
      const line = p.doc.lines[row]
      if (!line) break
      const y = this.y + r
      for (const f of line.fills) {
        const to = Math.min(f.to, area.width)
        fill(buf, x0 + f.from, y, to - f.from, 1, color(f.role === "quote" ? theme.textBlockQuoteBg : theme.textCodeBlockBg))
      }
      const fillAt = (col: number) => {
        let found: RGBA = bg
        for (const f of line.fills) if (col >= f.from && col < f.to) found = color(f.role === "quote" ? theme.textBlockQuoteBg : theme.textCodeBlockBg)
        return found
      }
      let col = 0
      for (const s of line.segments) {
        if (col >= area.width) break
        const w = Bun.stringWidth(s.text)
        const { fg, bg: segBg, attrs } = look(s, s.link !== undefined && s.link === p.focusedLink && this.hasFocus, fillAt(col))
        const text = col + w > area.width ? cutToCells(s.text, area.width - col) : s.text
        buf.drawText(text, x0 + col, y, fg, segBg, attrs)
        col += w
      }
      if (marked && row >= marked.from && row < marked.to) buf.drawText("▎", this.x, y, color(theme.dim), bg)
    }
    this.placeImages(p)
  }

  clearImages(): void {
    this.closeZoom()
    this.placeImages(null)
  }

  /** Shows the images of the visible rows, cut where the view cuts them. */
  private placeImages(p: MarkdownPreview | null): void {
    let images = p && this.imagesEnabled() ? p.doc.images : []
    if (p && this.enlarged) {
      const src = this.enlarged.src
      const image = p.sources.image?.(src)
      if (image) {
        const { width, height } = this.textArea()
        const ratio = image.width * this.cellAspect() / image.height
        const cols = Math.max(1, Math.min(width, Math.round(height * ratio)))
        const rows = Math.max(1, Math.min(height, Math.round(cols / ratio)))
        images = [{ src, alt: "Mermaid", row: p.scroll + ((height - rows) >> 1), col: (width - cols) >> 1, cols, rows }]
      } else this.closeZoom()
    }
    let changed = false
    images.forEach((img, i) => {
      const placed = this.placed[i] ?? this.addImage()
      changed = this.placeImage(placed, img, p!) || changed
    })
    for (let i = images.length; i < this.placed.length; i++) {
      const placed = this.placed[i]!
      if (placed.view.source !== undefined) {
        placed.view.source = undefined
        placed.key = ""
        changed = true
      }
    }
    // Moved images show in the next frame.
    if (changed) this.requestRender()
  }

  private addImage(): Placed {
    const view = new ImageRenderable(this._ctx, { position: "absolute", left: 0, top: 0, width: 1, height: 1, fit: "fill" })
    this.add(view)
    const placed = { view, key: "" }
    this.placed.push(placed)
    return placed
  }

  /** Puts one image where its rows show; true when anything changed. */
  private placeImage(placed: Placed, img: PreviewImage, p: MarkdownPreview): boolean {
    const source = p.sources.image?.(img.src)
    const top = Math.max(img.row, p.scroll)
    const bottom = Math.min(img.row + img.rows, p.scroll + this.height)
    if (!source || bottom <= top) {
      if (placed.view.source === undefined) return false
      placed.view.source = undefined
      placed.key = ""
      return true
    }
    const key = `${img.src} ${img.col} ${top - p.scroll} ${img.cols} ${bottom - top} ${top - img.row}`
    if (placed.key === key && placed.view.source === source) return false
    placed.key = key
    const v = placed.view
    v.left = 1 + img.col
    v.top = top - p.scroll
    v.width = img.cols
    v.height = bottom - top
    if (v.source !== source) v.source = source
    // The rows above the view and below it are cut off the image.
    const whole = top === img.row && bottom === img.row + img.rows
    const px = source.height / img.rows
    v.crop = whole
      ? null
      : { left: 0, top: Math.floor((top - img.row) * px), width: source.width, height: Math.max(1, Math.min(source.height, Math.round((bottom - top) * px))) }
    return true
  }

  protected override destroySelf(): void {
    for (const p of this.placed) if (!p.view.isDestroyed) p.view.source = undefined
    super.destroySelf()
  }
}
