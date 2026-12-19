import { ImageRenderable, type NativeImage, type Renderable, type RenderContext } from "@opentui/core"
import { loadChatArtwork, type ArtworkSource, type InlinePicture } from "./chat-artwork"
import { mermaidPicture } from "./mermaid"
import type { ChatRemoteImages } from "./chat-remote-images"
import { THUMBNAIL_ROWS } from "./chat-resources"
import type { RpcClient } from "./rpc"

export type ChatProject = { rpc: RpcClient; root: string; remoteImages?: ChatRemoteImages }
type Slot = { view: ImageRenderable; pending?: boolean; source?: ArtworkSource; image?: NativeImage; picture?: InlinePicture; key?: string }

export class ChatThumbnails {
  private slots: Slot[] = []
  private failed = new WeakSet<ArtworkSource>()
  private used = 0

  constructor(private ctx: RenderContext, private parent: Renderable, private project: ChatProject) {}

  readonly available = (source: ArtworkSource): boolean =>
    !this.failed.has(source) && (!("url" in source) || !!this.project.remoteImages?.allowed())

  private release(slot: Slot): void {
    slot.source = undefined
    slot.picture = undefined
    if (!slot.view.isDestroyed) slot.view.source = undefined
    slot.image?.dispose()
    slot.image = undefined
    slot.key = undefined
  }

  private create(): Slot {
    const view = new ImageRenderable(this.ctx, { position: "absolute", width: 1, height: 1, fit: "fill" })
    this.parent.add(view)
    return { view }
  }

  /** A slot belongs only to a visible image. Ignore stale loads after a
   * scroll, pane switch or a window closing while the server reads a file. */
  private async load(slot: Slot): Promise<void> {
    if (slot.pending) return
    slot.pending = true
    try {
      while (slot.source && !this.parent.isDestroyed) {
        const source = slot.source
        const local = "url" in source ? await this.project.remoteImages?.read(source.url)
          : "mermaid" in source ? await mermaidPicture(source.mermaid) : source
        if (this.parent.isDestroyed || slot.source !== source) continue
        if (!this.available(source)) return
        const image = local && await loadChatArtwork(this.project.rpc, this.project.root, local).catch(() => undefined)
        if (this.parent.isDestroyed || slot.source !== source) {
          image?.dispose()
          continue
        }
        if (!image) this.failed.add(source)
        else {
          slot.image = image
          if (local && "bytes" in local) slot.picture = local
        }
        this.parent.requestRender()
        return
      }
    } finally {
      slot.pending = false
    }
  }

  show(source: ArtworkSource, x: number, y: number, room: number, skip: number, count: number): { cols: number; rows: number; picture?: InlinePicture } | undefined {
    const slot = this.slots[this.used] ??= this.create()
    this.used++
    const previous = slot.source
    const sameImage = previous && ("path" in source
      ? "path" in previous && previous.path === source.path
      : "mermaid" in source ? "mermaid" in previous && previous.mermaid === source.mermaid
      : "svg" in source ? "svg" in previous && previous.svg === source.svg
      : "url" in source ? "url" in previous && previous.url === source.url : previous === source)
    if (!sameImage || !slot.image && previous !== source) {
      this.release(slot)
      slot.source = source
      void this.load(slot)
    }
    const image = slot.image
    if (!image) return
    const cols = Math.min(room, Math.max(1, Math.round(THUMBNAIL_ROWS * 2 * image.width / image.height)))
    const rows = Math.min(THUMBNAIL_ROWS, Math.max(1, Math.round(cols * image.height / image.width / 2)))
    const clipped = Math.min(count, rows - skip)
    const key = [x, y, cols, rows, skip, clipped].join()
    if (key === slot.key) return clipped > 0 ? { cols, rows: clipped, picture: slot.picture } : undefined
    slot.key = key
    const view = slot.view
    if (clipped <= 0) {
      view.source = undefined
      return
    }
    view.left = x - this.parent.x
    view.top = y - this.parent.y
    view.width = cols
    view.height = clipped
    if (view.source !== image) view.source = image
    const top = Math.floor(skip * image.height / rows)
    view.crop = clipped === rows ? null : {
      left: 0, top, width: image.width, height: Math.max(1, Math.floor((skip + clipped) * image.height / rows) - top),
    }
    this.parent.requestRender()
    return { cols, rows: clipped, picture: slot.picture }
  }

  finish(): void {
    for (let i = this.used; i < this.slots.length; i++) {
      const slot = this.slots[i]!
      if (slot.source) this.release(slot)
    }
    this.used = 0
  }
}
