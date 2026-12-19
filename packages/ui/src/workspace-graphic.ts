import { ImageRenderable, NativeImage, type Renderable, type RenderContext } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import { chars } from "./draw"
import { isFontFamily, type Appearance } from "./workspace-layout"

type Drawing = (ctx: SKRSContext2D, width: number, height: number) => void
type CanvasModule = typeof import("@napi-rs/canvas")
let canvas: CanvasModule | null | undefined

/** Load the platform font renderer only on terminals with a graphics protocol.
 * A missing native module must leave the keyboard and cell UI usable. */
export function graphics(): CanvasModule | null {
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

  get supported(): boolean {
    return !!this.view && this.view.effectiveProtocol !== "blocks"
  }

  /** Set animated image positions before OpenTUI lays out the next frame. */
  move(x: number, y: number): void {
    const view = this.view
    if (!view) return
    const left = x - this.parent.x
    const top = y - this.parent.y
    if (view.left !== left) view.left = left
    if (view.top !== top) view.top = top
  }

  // Text and curves use a doubled canvas. Pixel art already matches the cell grid.
  draw(
    x: number, y: number, cols: number, rows: number, content: string, paint: Drawing, background?: string,
    mode: "smooth" | "pixel" = "smooth",
  ): boolean {
    const view = this.view
    if (!view || !this.supported || cols < 1 || rows < 1) return this.hide()
    const mod = graphics()
    if (!mod) return this.hide()
    this.move(x, y)
    if (view.width !== cols) view.width = cols
    if (view.height !== rows) view.height = rows
    const key = cols + "/" + rows + "/" + mode + "/" + fontRevision + "/" + (background ?? "") + "/" + content
    if (key !== this.key) {
      const w = cols * 9
      const h = rows * 18
      const density = mode === "pixel" ? 1 : 2
      const layer = mod.createCanvas(w * density, h * density)
      const ctx = layer.getContext("2d")
      ctx.scale(density, density)
      ctx.textBaseline = "middle"
      if (background) {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
      }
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

/** Draw a tinted surface, then reflect the configured light along its rim.
 * Text and glyphs are painted afterwards, at full contrast. */
export function surfaceBox(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, radius: number, base: string, glass?: string): void {
  if (!glass || w < 3 || h < 3) return roundedBox(ctx, x, y, w, h, radius, base)
  ctx.save()
  ctx.translate(x, y)
  const r = Math.min(radius + 4, w / 2, h / 2)
  roundedBox(ctx, 0, 0, w, h, r, base)
  ctx.clip()
  // Keep the middle of a large sheet quiet behind labels and input.
  const edge = Math.min(0.32, 16 / h)
  const sheen = ctx.createLinearGradient(0, 0, 0, h)
  sheen.addColorStop(0, glass + "80")
  sheen.addColorStop(edge * 0.22, glass + "25")
  sheen.addColorStop(edge, glass + "00")
  sheen.addColorStop(1 - edge, "#0b336600")
  sheen.addColorStop(1 - edge * 0.25, "#0b234307")
  sheen.addColorStop(1, glass + "52")
  ctx.fillStyle = sheen
  ctx.fillRect(0, 0, w, h)

  if (h > 100) {
    const glow = ctx.createRadialGradient(w * 0.1, 0, 0, w * 0.1, 0, w * 0.8)
    glow.addColorStop(0, glass + "20")
    glow.addColorStop(0.48, glass + "09")
    glow.addColorStop(1, glass + "00")
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, w, h)
  }

  if (h > 100 || h < 70) {
    const diagonal = ctx.createLinearGradient(0, 0, w, h)
    diagonal.addColorStop(0, "#75dcff1a")
    diagonal.addColorStop(0.18, glass + "12")
    diagonal.addColorStop(0.45, glass + "00")
    diagonal.addColorStop(0.84, "#ac8cff10")
    diagonal.addColorStop(1, "#6de2ff14")
    ctx.fillStyle = diagonal
    ctx.fillRect(0, 0, w, h)
  }

  // Light catches opposite corners more strongly than the straight edges.
  const rim = ctx.createLinearGradient(0, 0, w, h)
  rim.addColorStop(0, glass)
  rim.addColorStop(0.14, glass + "c0")
  rim.addColorStop(0.42, glass + "40")
  rim.addColorStop(0.66, glass + "58")
  rim.addColorStop(0.92, glass + "d0")
  rim.addColorStop(1, glass + "65")
  ctx.strokeStyle = rim
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.roundRect(0.7, 0.7, w - 1.4, h - 1.4, r - 0.7)
  ctx.stroke()
  ctx.restore()
}

/** Kitty terminals can show their own background through transparent pixels.
 * Composite every edge on the workspace color, including the shadow. */
export function menuSurface(ctx: SKRSContext2D, w: number, h: number, bg: string, border: string, glass?: string): void {
  ctx.save()
  ctx.shadowColor = "#09112b30"
  ctx.shadowBlur = 5
  ctx.shadowOffsetY = 2
  roundedBox(ctx, 2, 1, w - 4, h - 4, 15, border)
  ctx.restore()
  // The two curves share a center so the border keeps its width around the corners.
  surfaceBox(ctx, 3.5, 2.5, w - 7, h - 7, glass ? 9.5 : 13.5, bg, glass)
}

const fallbackFonts = 'system-ui, "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif'
let family: string | undefined
let scale = 100
let fontRevision = 0

/** Query the same renderer that draws the UI, only when opening the font menu. */
export function workspaceFonts(): string[] {
  const mod = graphics()
  if (!mod) return []
  const names = mod.GlobalFonts.families.map(face => face.family).filter(isFontFamily)
  return [...new Set(names)].sort((a, b) => a.localeCompare(b))
}

export function setWorkspaceFont({ fontFamily, fontScale = 100 }: Pick<Appearance, "fontFamily" | "fontScale">): void {
  if (family === fontFamily && scale === fontScale) return
  family = fontFamily
  scale = fontScale
  fontRevision++
}

/** A proportional font can be much wider than the same title in cells. */
export function fitGraphicText(ctx: SKRSContext2D, title: string, room: number): string {
  if (ctx.measureText(title).width <= room) return title
  const parts = chars(title)
  let start = 0
  let end = parts.length
  while (start + 1 < end) {
    const mid = Math.floor((start + end) / 2)
    const label = parts.slice(0, mid).join("").trimEnd() + "…"
    if (ctx.measureText(label).width <= room) start = mid
    else end = mid
  }
  return parts.slice(0, start).join("").trimEnd() + "…"
}

export function popupFont(role: "title" | "label" | "detail", selected = false): string {
  if (role === "title") return font(20, 700)
  return font(role === "label" ? 16 : 14, selected ? 650 : 500)
}

/** An empty preview shows the system font. Size-only previews keep the selected family. */
export function font(size: number, weight = 500, preview?: { family?: string; scale?: number }): string {
  const sizeOnly = preview?.scale !== undefined && !("family" in preview)
  const name = !preview || sizeOnly ? family : preview.family
  const stack = name ? '"' + name + '", ' + fallbackFonts : fallbackFonts
  return weight + " " + (size * (preview?.scale ?? scale) / 100) + "px " + stack
}

/** Four cropped edges of one sheet. No image overlaps the live text, cursor,
 * selection, provider or send button in the middle rows. */
export class ComposerGlass {
  private readonly edges: WorkspaceGraphic[]

  constructor(ctx: RenderContext, parent: Renderable) {
    this.edges = Array.from({ length: 4 }, () => new WorkspaceGraphic(ctx, parent, true))
  }

  draw(x: number, y: number, cols: number, surface: string, outside: string, glass: string, help: string, ink: string, rows = 5): boolean {
    if (!this.edges[0]!.supported || !graphics()) return this.hide()
    const parts = [[0, 0, cols, 1], [0, 1, 2, rows - 2], [cols - 2, 1, 2, rows - 2], [0, rows - 1, cols, 1]] as const
    const key = [cols, rows, surface, glass].join("/")
    parts.forEach(([dx, dy, width, height], index) => {
      const caption = dy === rows - 1 ? help : ""
      this.edges[index]!.draw(x + dx, y + dy, width, height, key + (caption ? caption + ink : ""), (ctx, w) => {
        surfaceBox(ctx, -dx * 9, -dy * 18, cols * 9, rows * 18, 20, surface, glass)
        if (caption) {
          ctx.font = font(12, 600)
          ctx.textAlign = "right"
          ctx.fillStyle = ink
          ctx.fillText(caption, w - 26, 8, w - 52)
        }
      }, outside)
    })
    return true
  }

  hide(): false {
    for (const edge of this.edges) edge.hide()
    return false
  }

  dispose(): void {
    for (const edge of this.edges) edge.dispose()
  }
}
