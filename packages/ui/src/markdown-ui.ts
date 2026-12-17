// The Markdown previews' data: their text (the open buffer's, unsaved
// changes too, else the file's), updates 300 ms after a change as VS Code
// does, code highlighting by the server's grammars, and local images read
// through the server, which keeps them inside the workspace or next to the
// document. Nothing is fetched from the network.

import { imageInfo, NativeImage } from "@opentui/core"
import type { BufferState, SettingValue, StyleSpan } from "@vstui/protocol"
import { imagePath } from "./markdown-links"
import { MarkdownPreview } from "./markdown-preview"
import { MAX_INLINE_IMAGES, type MarkdownSettings } from "./markdown-render"
import type { RpcClient } from "./rpc"

/** A preview shows a change this long after it (VS Code's throttle). */
export const PREVIEW_DELAY_MS = 300
/** A file larger than this is not read for a preview: it shows only the
 * start of a text anyway (`MAX_TEXT_CHARS`). */
export const MAX_PREVIEW_FILE_BYTES = 16 * 1024 * 1024
/** Images larger than this many pixels are not decoded. */
const MAX_IMAGE_PIXELS = 4096 * 4096
/** Images are kept at most this many pixels wide and high: a preview
 * draws them no larger. */
const MAX_DRAWN_SIZE = 1024
/** Images kept decoded, for all previews. */
const MAX_CACHED_IMAGES = 64
/** Code blocks asked to be highlighted at once. */
const MAX_HIGHLIGHTS_IN_FLIGHT = 32

export type MarkdownHost = {
  rpc: RpcClient
  root: string
  /** Runs a task in the window's queue. */
  run: (task: () => Promise<void>) => void
  settings: () => Record<string, SettingValue>
  /** The open buffer of a file. */
  buffer: (path: string) => BufferState | undefined
  /** Whether the terminal draws images, and how many times taller than wide a cell is. */
  images: () => { enabled: boolean; cellAspect: number }
}

/** The preview's settings, from the effective `markdown.*` settings. */
export function markdownSettings(value: Record<string, SettingValue>): MarkdownSettings {
  return {
    breaks: value["markdown.preview.breaks"] === true,
    linkify: value["markdown.preview.linkify"] !== false,
    typographer: value["markdown.preview.typographer"] === true,
    math: value["markdown.math.enabled"] !== false,
    frontMatter: value["markdown.previewFrontMatter"] === "show" ? "show" : "hide",
  }
}

type CachedImage = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; image: NativeImage; width: number; height: number }

export class MarkdownUi {
  readonly previews = new Set<MarkdownPreview>()
  private readonly timers = new Map<MarkdownPreview, ReturnType<typeof setTimeout>>()
  /** Code block spans by language and code; null while asked for. Only
   * the blocks the open previews show are kept. */
  private readonly highlights = new Map<string, StyleSpan[][] | null>()
  private inFlight = 0
  /** A layout of every preview with what arrived is queued. */
  private refreshing = false
  /** A block was not asked for: too many were out. */
  private deferred = false
  /** Images by their absolute path. */
  private readonly images = new Map<string, CachedImage>()
  /** The settings the previews were parsed with, as JSON. */
  private settingsKey = ""

  constructor(private readonly host: MarkdownHost) {}

  settings(): MarkdownSettings {
    return markdownSettings(this.host.settings())
  }

  /** A setting of `markdown.preview.*` that is on unless set false. */
  enabled(key: "scrollPreviewWithEditor" | "scrollEditorWithPreview" | "markEditorSelection" | "doubleClickToSwitchToEditor"): boolean {
    return this.host.settings()[`markdown.preview.${key}`] !== false
  }

  /** `markdown.preview.openMarkdownLinks`. */
  openLinksInPreview(): boolean {
    return this.host.settings()["markdown.preview.openMarkdownLinks"] !== "inEditor"
  }

  create(resource: string, locked: boolean): MarkdownPreview {
    const p: MarkdownPreview = new MarkdownPreview(resource, locked, {
      settings: () => this.settings(),
      highlight: (language, code) => this.highlight(language, code),
      imageSize: (src) => this.imageSize(p, src),
      image: (src) => this.image(p, src),
      cellAspect: () => this.host.images().cellAspect,
    })
    this.previews.add(p)
    return p
  }

  /** Forgets a closed preview; with none left, the images go too. */
  close(p: MarkdownPreview): void {
    this.previews.delete(p)
    this.cancel(p)
    if (this.previews.size > 0) return
    for (const cached of this.images.values()) if (cached.kind === "ready") cached.image.dispose()
    this.images.clear()
    this.highlights.clear()
  }

  dispose(): void {
    for (const p of [...this.previews]) this.close(p)
  }

  private cancel(p: MarkdownPreview): void {
    const timer = this.timers.get(p)
    if (timer) clearTimeout(timer)
    this.timers.delete(p)
  }

  /** Reads the preview's text now: the open buffer's, else the file's. */
  async load(p: MarkdownPreview): Promise<void> {
    this.cancel(p)
    const buffer = this.host.buffer(p.resource)
    try {
      if (buffer) {
        const result = await this.host.rpc.call("buffer/text", { bufferId: buffer.bufferId, includeText: true })
        p.setText(result.text ?? "", result.version)
      } else {
        const { size } = await this.host.rpc.call("fs/stat", { path: p.resource })
        if (size > MAX_PREVIEW_FILE_BYTES) throw new Error(`it is larger than ${MAX_PREVIEW_FILE_BYTES / 1024 / 1024} MB.`)
        const { data } = await this.host.rpc.call("fs/readFile", { path: p.resource })
        p.setText(Buffer.from(data, "base64").toString("utf8"), -1)
      }
    } catch (e) {
      p.text = null
      p.error = `Could not read ${p.resource}: ${e instanceof Error ? e.message : String(e)}`
      p.parse()
      return
    }
    this.loadImages(p)
  }

  /** Shows a new file in an unlocked preview. */
  async retarget(p: MarkdownPreview, resource: string): Promise<void> {
    p.resource = resource
    p.scroll = 0
    p.focusedLink = -1
    p.cursorLine = -1
    p.version = -1
    await this.load(p)
  }

  /** A buffer changed: its previews show the new text after the delay,
   * mark the editor's line, and scroll with the editor
   * (`markdown.preview.scrollPreviewWithEditor`). */
  bufferChanged(state: BufferState): void {
    for (const p of this.previews) {
      if (p.resource !== state.path) continue
      p.cursorLine = this.enabled("markEditorSelection") ? state.cursorLine - 1 : -1
      const top = state.frame.top
      if (top !== p.editorTop) {
        p.editorTop = top
        const own = p.expectTop === top
        p.expectTop = null
        if (!own && this.enabled("scrollPreviewWithEditor")) p.revealLine(top)
      }
      if (state.version === p.version || this.timers.has(p)) continue
      this.timers.set(
        p,
        setTimeout(() => {
          this.timers.delete(p)
          this.host.run(() => (this.previews.has(p) ? this.load(p) : Promise.resolve()))
        }, PREVIEW_DELAY_MS),
      )
    }
  }

  /** Files changed on disk: previews of files without a buffer read them
   * again, and changed images are read again. */
  async filesChanged(paths: string[]): Promise<void> {
    const changed = new Set(paths)
    let images = false
    for (const path of paths) {
      const cached = this.images.get(path)
      if (!cached) continue
      if (cached.kind === "ready") cached.image.dispose()
      this.images.delete(path)
      images = true
    }
    for (const p of this.previews) {
      if (changed.has(p.resource) && !this.host.buffer(p.resource)) await this.load(p)
      else if (images) {
        p.relayout()
        this.loadImages(p)
      }
    }
  }

  /** Settings changed: previews parse again when theirs did. */
  settingsChanged(): void {
    const key = JSON.stringify(this.settings())
    if (key === this.settingsKey) return
    const first = this.settingsKey === ""
    this.settingsKey = key
    if (!first) for (const p of this.previews) p.parse()
  }

  /** Lays every preview out again: the terminal's image support became known. */
  relayoutAll(): void {
    for (const p of this.previews) {
      p.relayout()
      this.loadImages(p)
    }
  }

  // --- Code highlighting ---

  private highlight(language: string, code: string): StyleSpan[][] | undefined {
    const key = highlightKey(language, code)
    const cached = this.highlights.get(key)
    if (cached !== undefined) return cached ?? undefined
    if (this.inFlight >= MAX_HIGHLIGHTS_IN_FLIGHT) {
      this.deferred = true
      return undefined
    }
    this.highlights.set(key, null)
    this.inFlight++
    const answered = (lines: StyleSpan[][]) => {
      this.inFlight--
      this.highlights.set(key, lines)
      // A new layout shows the colors, and asks for the blocks deferred.
      if (lines.some((l) => l.length > 0) || this.deferred) this.refresh()
    }
    void this.host.rpc.call("syntax/highlight", { language, text: code }).then(
      (result) => answered(result.lines),
      () => answered([]),
    )
    return undefined
  }

  /** Lays the previews out again with what arrived: once for all that
   * arrived meanwhile. Highlights no preview shows any more go. */
  private refresh(): void {
    if (this.refreshing) return
    this.refreshing = true
    this.host.run(async () => {
      this.refreshing = false
      this.deferred = false
      for (const p of this.previews) p.relayout()
      const shown = new Set([...this.previews].flatMap((p) => p.doc.fences.map((f) => highlightKey(f.language, f.code))))
      for (const [key, spans] of this.highlights) if (spans !== null && !shown.has(key)) this.highlights.delete(key)
    })
  }

  // --- Images ---

  private imageKey(p: MarkdownPreview, src: string): string | null {
    return imagePath(src, p.resource, this.host.root)
  }

  private imageSize(p: MarkdownPreview, src: string): { width: number; height: number } | undefined {
    if (!this.host.images().enabled) return undefined
    const key = this.imageKey(p, src)
    const cached = key ? this.images.get(key) : undefined
    return cached?.kind === "ready" ? { width: cached.width, height: cached.height } : undefined
  }

  private image(p: MarkdownPreview, src: string): NativeImage | undefined {
    const key = this.imageKey(p, src)
    const cached = key ? this.images.get(key) : undefined
    return cached?.kind === "ready" ? cached.image : undefined
  }

  /** The files of the images a preview can draw inline. */
  private wantedImages(p: MarkdownPreview): Set<string> {
    const wanted = new Set<string>()
    for (const src of p.doc.imageRefs) {
      const path = this.imageKey(p, src)
      if (path) wanted.add(path)
      if (wanted.size >= MAX_INLINE_IMAGES) break
    }
    return wanted
  }

  /** Reads the local images a preview names, when the terminal draws images. */
  private loadImages(p: MarkdownPreview): void {
    if (!this.host.images().enabled) return
    for (const path of this.wantedImages(p)) {
      if (this.images.has(path)) continue
      this.evictImages()
      this.images.set(path, { kind: "loading" })
      void this.host.rpc.call("markdown/image", { path, document: p.resource }).then(
        ({ data }) => {
          const cached = decodeImage(Buffer.from(data, "base64"))
          if (!this.images.has(path)) {
            if (cached.kind === "ready") cached.image.dispose()
            return
          }
          this.images.set(path, cached)
          if (cached.kind === "ready") this.refresh()
        },
        () => this.images.set(path, { kind: "failed" }),
      )
    }
  }

  /** Makes room for one more image: the oldest that no preview names goes,
   * else the oldest. A view that draws it keeps its own reference. */
  private evictImages(): void {
    if (this.images.size < MAX_CACHED_IMAGES) return
    const wanted = new Set([...this.previews].flatMap((p) => [...this.wantedImages(p)]))
    for (const [path, cached] of this.images) {
      if (this.images.size < MAX_CACHED_IMAGES) return
      if (wanted.has(path)) continue
      if (cached.kind === "ready") cached.image.dispose()
      this.images.delete(path)
    }
    while (this.images.size >= MAX_CACHED_IMAGES) {
      const [oldest, cached] = this.images.entries().next().value!
      if (cached.kind === "ready") cached.image.dispose()
      this.images.delete(oldest)
    }
  }
}

function highlightKey(language: string, code: string): string {
  return `${language}\u0000${code}`
}

/** Decodes an image, made smaller to fit in `MAX_DRAWN_SIZE` pixels each way. */
function decodeImage(bytes: Uint8Array): CachedImage {
  try {
    const info = imageInfo(bytes)
    if (info.width <= 0 || info.height <= 0 || info.width * info.height > MAX_IMAGE_PIXELS) return { kind: "failed" }
    let image = NativeImage.decode(bytes)
    const scale = MAX_DRAWN_SIZE / Math.max(image.width, image.height)
    if (scale < 1) {
      const smaller = image.resize({ width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) })
      image.dispose()
      image = smaller
    }
    return { kind: "ready", image, width: info.width, height: info.height }
  } catch {
    return { kind: "failed" }
  }
}
