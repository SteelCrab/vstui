import { TextAttributes, type OptimizedBuffer, type RGBA } from "@opentui/core"
import type { AgentEntry, TranscriptLine } from "./agents-view"
import type { ChatTypography } from "./chat-typography"
import { chatCodeLink, chatResources } from "./chat-resources"
import { fill, width } from "./draw"
import { cutToCells, DEFAULT_MARKDOWN_SETTINGS, renderMarkdown, type PreviewLine } from "./markdown-render"
import { color, currentTheme, theme } from "./theme"

const settings = { ...DEFAULT_MARKDOWN_SETTINGS, breaks: true, frontMatter: "show" as const }
// Skip the parser for plain replies, including indentation and repeated spaces.
const markup = /[*_`]|~~|https?:\/\/|mailto:|<file:\/\/|\][(\[]|\|[ \t]*:?-|^ {0,3}(?:#{1,6}\s|>|[-+]\s|\d{1,9}[.)]\s|[-=]{2,})/im

/** Render locally only. No link following, image fetches or language service requests. */
export function chatMarkdown(entry: Extract<AgentEntry, { kind: "agent" }>, columns: number, textDiagrams: boolean): TranscriptLine[] | undefined {
  if (!markup.test(entry.text)) return
  const wraps = new Map<number, boolean>()
  let doc
  try {
    doc = renderMarkdown(entry.text, settings, { width: columns, textDiagrams, inlineCodeLink: chatCodeLink, onWrap: (row, space) => wraps.set(row, !!space) })
  } catch {
    // A malformed or incomplete streaming reply can still be shown verbatim.
    return
  }
  if (!doc.lines.some(line => line.fills.length || line.segments.some(s => s.role !== "text" || s.attrs))) return
  const rows: TranscriptLine[] = doc.lines.map((markdown, row) => ({
    text: markdown.segments.map(s => s.text).join(""),
    style: "agent", entry, continued: wraps.has(row), spaceBefore: wraps.get(row), markdown,
  }))
  chatResources(entry, rows, doc)
  return rows
}

export function paintChatMarkdown(buf: OptimizedBuffer, x: number, y: number, columns: number, line: PreviewLine,
  foreground: RGBA, background: RGBA, typography?: ChatTypography): void {
  const palette = currentTheme().workspace
  const accent = color(palette.accent ?? theme.accent)
  const dim = color(palette["chat.context"] ?? theme.dim)
  const code = color(palette["composer.background"] ?? theme.textCodeBlockBg)
  const quote = color(palette["sidebar.background"] ?? theme.textBlockQuoteBg)
  for (const f of line.fills) {
    fill(buf, x + f.from, y, Math.min(columns, f.to) - f.from, 1, f.role === "quote" ? quote : code)
  }
  let col = 0
  for (const part of line.segments) {
    if (col >= columns) break
    let fg = foreground
    let bg = background
    let attrs = part.attrs
    for (const f of line.fills) {
      if (col >= f.from && col < f.to) bg = f.role === "quote" ? quote : code
    }
    switch (part.role) {
      case "heading": attrs |= TextAttributes.BOLD; fg = accent; break
      case "bullet":
      case "quoteBar": fg = accent; break
      case "code": bg = code; fg = accent; break
      case "codeBlock": fg = color(palette["composer.foreground"] ?? theme.fg); break
      case "math": attrs |= TextAttributes.ITALIC; break
      case "image":
      case "dim":
      case "separator":
      case "border": fg = dim; break
    }
    if (part.link !== undefined) {
      fg = accent
      attrs |= TextAttributes.UNDERLINE
    }
    const cells = width(part.text)
    const value = cells > columns - col ? cutToCells(part.text, columns - col) : part.text
    if (value) {
      buf.drawText(value, x + col, y, fg, bg, attrs)
      if (part.role === "text" || part.role === "heading" || part.role === "link" || part.role === "image" || part.role === "dim") {
        typography?.draw(x + col, y, value, fg, bg, attrs)
      }
    }
    col += cells
  }
}
