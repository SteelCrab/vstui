import { fileURLToPath } from "node:url"
import type { AgentEntry, TranscriptLine } from "./agents-view"
import { isArtworkPath, type ArtworkSource } from "./chat-artwork"
import { remoteImageUrl } from "./chat-remote-images"
import { width } from "./draw"
import { rawMarkdownLinks, type PreviewDoc } from "./markdown-render"

export type ChatFile = { path: string; line?: number; external?: true }
export type FileRange = { start: number; cells: number; file: ChatFile }
export const THUMBNAIL_ROWS = 6

/** Chat paths are relative to the project. The server still has to check
 * the resolved path, including symlinks, before returning any bytes. */
export function chatFile(value: string, encoded = false): ChatFile | undefined {
  const match = /^(.+?)(?:#L(\d+)(?:[C,]\d+)?(?:-L?\d+(?:C\d+)?)?|:(\d+)(?::\d+)?)?$/i.exec(value.trim())
  if (!match) return
  let path = match[1]!
  try {
    if (/^file:\/\//i.test(path)) path = fileURLToPath(path)
    else if (encoded) path = decodeURIComponent(path.split(/[?#]/, 1)[0]!)
  } catch {
    return
  }
  if (!path || path.length > 4096 || /^[a-z][\w+.-]*:|^\/\/|[\p{Cc}\p{Cf}]/iu.test(path) || path.split("/").includes("..")) return
  const line = Number(match[2] ?? match[3])
  return Number.isSafeInteger(line) && line > 0 ? { path, line } : { path }
}

const filename = /^(?:[^\s"'<>]*\/)?[^/\s"'<>]+\.[a-z0-9]{1,12}(?:#L\d+(?:[C,]\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)?$/i

function external(href: string): boolean {
  return href.length <= 4096 && /^(?:https?:\/\/|mailto:)/i.test(href)
    && !/[\s\p{Cc}\p{Cf}]/u.test(href) && URL.canParse(href)
}

/** An agent often puts a URL or a file name in backticks. Match the entire
 * span, never a fragment that happens to look like a path after wrapping. */
export function chatCodeLink(code: string): string | undefined {
  if (external(code)) return code
  if (code.length <= 4096 && filename.test(code) && chatFile(code, true)) return code
}

/** Match the unwrapped text first. The last row of a long path must not
 * become a link to a different, shorter file. */
function rawLinks(source: string, rows: TranscriptLine[], addImage?: (path: string) => void): void {
  const text = source.replace(/\t/g, "    ")
  const links: { index: number; lastIndex: number; file: ChatFile }[] = []
  if (/(?:https?:\/\/|mailto:)/i.test(text)) {
    for (const { index, lastIndex, href } of rawMarkdownLinks(text)) {
      if (external(href)) links.push({ index, lastIndex, file: { path: href, external: true } })
    }
  }
  // User file attachments carry their own trusted path. Only the assistant
  // can name a local file by writing its path on a line by itself.
  if (addImage && text.includes(".")) {
    for (const match of text.matchAll(/^\S+$/gm)) {
      const value = match[0]
      if (value.length > 4096 || !filename.test(value)) continue
      const file = chatFile(value)
      if (!file) continue
      links.push({ index: match.index, lastIndex: match.index + value.length, file })
      addImage(file.path)
    }
    links.sort((a, b) => a.index - b.index)
  }

  let offset = 0
  let index = 0
  for (const row of rows) {
    if (index === links.length) break
    // A hard line break or an omitted wrapping space consumes one character.
    if (row !== rows[0] && (!row.continued || row.spaceBefore)) offset++
    const end = offset + row.text.length
    while (index < links.length && links[index]!.index < end) {
      const link = links[index]!
      const from = Math.max(0, link.index - offset)
      const to = Math.min(row.text.length, link.lastIndex - offset)
      if (from < to) {
        (row.files ??= []).push({ start: width(row.text.slice(0, from)), cells: width(row.text.slice(from, to)), file: link.file })
      }
      if (link.lastIndex > end) break
      index++
    }
    offset = end
  }
}

/** Annotate a wrapped reply once. No file access, including while streaming. */
export function chatResources(entry: AgentEntry, rows: TranscriptLine[], doc?: PreviewDoc): void {
  if (!rows.length || (entry.kind !== "agent" && entry.kind !== "user")) return
  const previews = new Map<string, ArtworkSource>()
  const addImage = (path: string) => {
    if (previews.size < 4 && isArtworkPath(path)) previews.set(path, { path })
  }
  const imageLinks = doc?.imageRefs.map((src): ChatFile | undefined => {
    if (external(src)) {
      const url = remoteImageUrl(src)
      if (entry.kind === "agent" && url && previews.size < 4) previews.set(url.href, { url: url.href })
      return { path: src, external: true }
    }
    const file = chatFile(src, true)
    if (file) addImage(file.path)
    return file
  })
  if (!doc) rawLinks(entry.text, rows, entry.kind === "agent" ? addImage : undefined)
  if (entry.kind === "user") {
    let col = 1
    for (const item of entry.attachments ?? []) {
      const cells = width(item.name)
      if (item.path) {
        addImage(item.path)
        if (col + cells <= width(rows[0]!.text)) {
          (rows[0]!.files ??= []).push({ start: col, cells, file: { path: item.path } })
        }
      }
      col += cells + 2
    }
  } else {
    const links = doc?.links.map(({ href }): ChatFile | undefined =>
      external(href) ? { path: href, external: true } : chatFile(href, true))
    for (const row of rows) {
      let col = 0
      for (const seg of row.markdown?.segments ?? []) {
        const cells = width(seg.text)
        const file = seg.link !== undefined ? links?.[seg.link] : seg.imageRef !== undefined ? imageLinks?.[seg.imageRef] : undefined
        if (file) {
          (row.files ??= []).push({ start: col, cells, file })
          if (!file.external) addImage(file.path)
        } else if (seg.link !== undefined) delete seg.link
        col += cells
      }
    }
    let diagrams = 0
    for (const { code, diagram } of doc?.fences ?? []) {
      if (diagram && diagram.rows && diagrams++ < 4) {
        rows[diagram.row]!.diagram = { source: { mermaid: code }, rows: diagram.rows }
      }
    }
    const inline = doc?.fences.filter(f => /^(?:svg|xml)$/i.test(f.language)).map(f => f.code) ?? []
    if (entry.text.trimStart().startsWith("<svg")) inline.push(entry.text)
    for (const code of inline) {
      if (previews.size >= 4) break
      if (code.length <= 256 * 1024 && /^\s*<svg\b[^]*<\/svg>\s*$/i.test(code)) previews.set(code.trim(), { svg: code.trim() })
    }
  }
  if (previews.size) rows.at(-1)!.previews = [...previews.values()]
}
