import { ImageRenderable, NativeImage, type Renderable, type RenderContext } from "@opentui/core"
import { bake } from "./activity-icons"

type Edge = { view: ImageRenderable; image?: NativeImage; key?: string }

/** Only the empty columns at each end are images. Text, cursor, selection
 * and mouse targets stay in the terminal grid. */
export class RoundedEnds {
  private readonly edges: Edge[] = []
  private used = 0

  constructor(private ctx: RenderContext, private parent: Renderable, private enabled: boolean) {}

  private create(): Edge {
    const view = new ImageRenderable(this.ctx, { position: "absolute", left: 0, top: 0, width: 1, height: 1, fit: "fill" })
    this.parent.add(view)
    const edge = { view }
    this.edges.push(edge)
    return edge
  }

  draw(x: number, y: number, w: number, rows: number, surface: string, background: string, halfRows = false): boolean {
    const cols = rows === 1 ? 1 : 2
    if (!this.enabled || w < 2 * cols || rows > 8 || surface === background) return false
    const first = this.edges[this.used] ?? this.create()
    if (first.view.effectiveProtocol === "blocks") return false
    const width = 24 * cols
    const cellHeight = Math.min(96, Math.max(24, Math.round(first.view.cellAspectRatio * 24)))
    const height = rows * cellHeight
    const key = [surface, background, cols, height, cellHeight, halfRows].join(" ")
    for (const right of [false, true]) {
      const edge = this.edges[this.used++] ?? this.create()
      const view = edge.view
      const left = x - this.parent.x + (right ? w - cols : 0)
      const top = y - this.parent.y
      if (view.left !== left) view.left = left
      if (view.top !== top) view.top = top
      if (view.width !== cols) view.width = cols
      if (view.height !== rows) view.height = rows
      if (edge.key !== key) {
        const inset = halfRows ? cellHeight / 2 : 0
        const radius = Math.min(width, height / 2 - inset)
        const alpha = new Uint8Array(width * height)
        for (let j = 0; j < height; j++) {
          const dy = Math.max(0, radius + inset - Math.min(j + 0.5, height - j - 0.5))
          for (let i = 0; i < width; i++) {
            const dx = Math.max(0, radius - i - 0.5)
            const coverage = Math.min(1, Math.max(0, radius + 0.5 - Math.sqrt(dx * dx + dy * dy)))
            alpha[j * width + (right ? width - i - 1 : i)] = Math.round(255 * coverage)
          }
        }
        const pixels = bake({ width, height, alpha }, surface, background, width, height)
        const previous = edge.image
        edge.image = NativeImage.fromRgba(pixels, width, height)
        edge.key = key
        view.source = edge.image
        previous?.dispose()
      } else if (!view.source) view.source = edge.image
    }
    return true
  }

  /** Reuse placements across redraws and remove unused ones on a scroll,
   * resize, protocol change or when another panel covers this surface. */
  finish(): void {
    for (let i = this.used; i < this.edges.length; i++) {
      const view = this.edges[i]!.view
      if (view.source) view.source = undefined
    }
    this.used = 0
  }

  dispose(): void {
    for (const edge of this.edges) edge.image?.dispose()
  }
}
