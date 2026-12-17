// Markdown language features that VS Code's Markdown extension gives
// beside the preview: Go to Definition on a link opens the linked file, at
// its heading or line; on a reference link, its definition. Links are
// found on the cursor's line; nothing is fetched or run.

import type { LocationItem, SymbolItem } from "@vstui/protocol"
import type { LanguageProvider } from "./language-providers"
import { lineFragment, resolveLink, slugMatches } from "./markdown-links"
import { markdownHeadings } from "./markdown-render"
import { MAX_PREVIEW_FILE_BYTES } from "./markdown-ui"
import type { RpcClient } from "./rpc"

/** What a link at the cursor names: a target as written, or the label of
 * a reference definition (lower case, as labels match). */
export type LinkAtCursor = { kind: "target"; target: string } | { kind: "reference"; label: string }

/** `[text](target "title")` and `![alt](<target>)`. */
const INLINE = /!?\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|[^\s)]*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
/** `[text][label]`, `[label][]` and `[label]`. */
const REFERENCE = /\[((?:\\.|[^\]\\])+)\](?:\[((?:\\.|[^\]\\])*)\])?/g
/** `[label]: target`. */
const DEFINITION = /^ {0,3}\[((?:\\.|[^\]\\])+)\]:\s*(<[^>\n]*>|\S+)/

const unwrap = (target: string) => (target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target)
const label = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase()

/** Links are looked for this many chars each side of the cursor: the
 * patterns can scan from each `[` to the end, so a long line is not
 * searched whole. */
const WINDOW = 1000

/** The link of `line` at char `character`, if any. */
export function linkAt(line: string, character: number): LinkAtCursor | null {
  const definition = DEFINITION.exec(line)
  if (definition) return { kind: "target", target: unwrap(definition[2]!) }
  const from = Math.max(0, character - WINDOW)
  const near = line.slice(from, character + WINDOW)
  const at = character - from
  const inline: [number, number][] = []
  for (const m of near.matchAll(INLINE)) {
    const end = m.index + m[0].length
    if (at >= m.index && at < end) return { kind: "target", target: unwrap(m[2]!) }
    inline.push([m.index, end])
  }
  for (const m of near.matchAll(REFERENCE)) {
    const end = m.index + m[0].length
    if (inline.some(([start, to]) => m.index < to && end > start)) continue
    if (at < m.index || at >= end) continue
    const name = m[2] ? m[2] : m[1]!
    return { kind: "reference", label: label(name) }
  }
  return null
}

/** Where Go to Definition on a link goes. */
export type MarkdownLocation = { path: string; line: number; preview: string }

/** The definition of the link at `at` in a Markdown document: the linked
 * file at its heading (`#slug`) or line (`#L12`), a heading of the same
 * document, or a reference's definition. `read` gives a file's text, or
 * null when it is no file. */
export async function markdownDefinition(
  text: string,
  at: { line: number; character: number },
  document: string,
  root: string,
  read: (path: string) => Promise<string | null>,
): Promise<MarkdownLocation | null> {
  const lines = text.split("\n")
  const link = linkAt(lines[at.line] ?? "", at.character)
  if (!link) return null
  if (link.kind === "reference") {
    const line = lines.findIndex((l) => {
      const m = DEFINITION.exec(l)
      return m !== null && label(m[1]!) === link.label
    })
    return line < 0 ? null : { path: document, line, preview: lines[line]!.trim() }
  }
  const target = resolveLink(link.target, document, root)
  if (target.kind === "external" || target.kind === "refused") return null
  const path = target.kind === "anchor" ? document : target.path
  const fragment = target.fragment
  const content = path === document ? text : await read(path)
  if (content === null) return null
  const place = fragment ? lineFragment(fragment) : null
  if (place) return { path, line: place.line, preview: content.split("\n")[place.line]?.trim() ?? "" }
  if (fragment && target.kind !== "file") {
    const heading = markdownHeadings(content).find((h) => slugMatches(h.slug, fragment))
    if (heading) return { path, line: heading.line, preview: heading.text }
  }
  return { path, line: 0, preview: content.split("\n")[0]?.trim() ?? "" }
}

/** A file's text, for its headings: its open buffer's (`bufferId`), else
 * the file's; null when it is no file. A file larger than
 * `MAX_PREVIEW_FILE_BYTES` is not read: its text is "", and it opens at its
 * top. */
export async function readMarkdownText(rpc: RpcClient, path: string, bufferId?: number): Promise<string | null> {
  if (bufferId !== undefined) return (await rpc.call("buffer/text", { bufferId, includeText: true })).text ?? ""
  const stat = await rpc.call("fs/stat", { path }).catch(() => null)
  if (!stat?.isFile) return null
  if (stat.size > MAX_PREVIEW_FILE_BYTES) return ""
  const { data } = await rpc.call("fs/readFile", { path })
  return Buffer.from(data, "base64").toString("utf8")
}

/** Markdown's document symbols, as VS Code's Markdown extension gives
 * them: its headings, nested by level. Each selects the heading's text on
 * its line (a setext heading's text line). */
export function markdownSymbols(text: string): SymbolItem[] {
  const lines = text.split("\n")
  const levels: number[] = []
  return markdownHeadings(text).map((h) => {
    while (levels.length > 0 && levels[levels.length - 1]! >= h.level) levels.pop()
    const depth = levels.length
    levels.push(h.level)
    const line = (lines[h.line] ?? "").trimEnd()
    const start = [...line].length - [...line.trimStart()].length
    return { name: `${"#".repeat(h.level)} ${h.text}`, kind: 15, depth, line: h.line, start, end: [...line].length }
  })
}

/** Go to Definition on links of Markdown files, as a language provider. */
export function markdownProvider(rpc: RpcClient, root: string): LanguageProvider {
  const read = (path: string) => readMarkdownText(rpc, path)
  return {
    locations: async (tab, kind): Promise<LocationItem[]> => {
      if (kind !== "definition" || tab.language !== "markdown") return []
      const result = await rpc.call("buffer/text", { bufferId: tab.bufferId, includeText: true })
      const cursor = result.selections[0]?.active
      if (!cursor || result.text === null) return []
      const found = await markdownDefinition(result.text, cursor, tab.path, root, read)
      return found ? [{ path: found.path, line: found.line, start: 0, end: 0, preview: found.preview }] : []
    },
  }
}
