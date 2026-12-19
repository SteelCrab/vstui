import { ImageRenderable, NativeImage, type Renderable, type RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"

type Drawing = (ctx: SKRSContext2D, width: number, height: number) => void
type CanvasModule = typeof import("@napi-rs/canvas")
let canvas: CanvasModule | null | undefined

/** Load the platform font renderer only on terminals with a graphics protocol.
 * A missing native module must leave the keyboard and cell UI usable. */
function graphics(): CanvasModule | null {
  if (canvas !== undefined) return canvas
  try {
    canvas = require("@napi-rs/canvas") as CanvasModule
  } catch {
    canvas = null
  }
  return canvas
}

/** A cached image for a non-editable control. Its paint coordinates use a
 * 9 by 18 grid. The cell layout remains the source of pointer hit targets. */
export class WorkspaceGraphic {
  private view?: ImageRenderable
  private source?: NativeImage
  private key?: string

  constructor(ctx: RenderContext, private parent: Renderable, enabled: boolean) {
    if (!enabled) return
    this.view = new ImageRenderable(ctx, { position: "absolute", left: 0, top: 0, width: 1, height: 1, fit: "fill" })
    parent.add(this.view)
  }

  draw(x: number, y: number, cols: number, rows: number, content: string, paint: Drawing): boolean {
    const view = this.view
    if (!view || view.effectiveProtocol === "blocks" || cols < 1 || rows < 1) return this.hide()
    const mod = graphics()
    if (!mod) return this.hide()
    const left = x - this.parent.x
    const top = y - this.parent.y
    if (view.left !== left) view.left = left
    if (view.top !== top) view.top = top
    if (view.width !== cols) view.width = cols
    if (view.height !== rows) view.height = rows
    const key = cols + "/" + rows + "/" + content
    if (key !== this.key) {
      const w = cols * 9
      const h = rows * 18
      const layer = mod.createCanvas(w * 2, h * 2)
      const ctx = layer.getContext("2d")
      ctx.scale(2, 2)
      ctx.textBaseline = "middle"
      paint(ctx, w, h)
      const previous = this.source
      this.source = NativeImage.fromRgba(layer.data(), layer.width, layer.height)
      this.key = key
      view.source = this.source
      previous?.dispose()
    } else if (!view.source) view.source = this.source
    return true
  }

  hide(): false {
    if (this.view?.source) this.view.source = undefined
    return false
  }

  dispose(): void {
    this.source?.dispose()
  }
}

export function roundedBox(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, radius: number, color: string): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, radius)
  ctx.fill()
}

export function font(size: number, weight = 500): string {
  return weight + ' ' + size + 'px system-ui, "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif'
}
