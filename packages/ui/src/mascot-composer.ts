import type { OptimizedBuffer } from "@opentui/core"
import { color } from "./theme"
import { drawPixelMascot, mascotFrames, mascotHeight, mascotWidth, paintSprite, type MascotFrame } from "./pixel-mascot"
import { mascotAction } from "./mascot-motion"
import { graphics, type WorkspaceGraphic } from "./workspace-graphic"

type MascotLayout =
  | { text: true; cols: 12 | 16; rows: number }
  | { text: false; cols: 8 | 10; rows: number }

export function mascotLayout(art: WorkspaceGraphic, compact: boolean, room: number): MascotLayout | undefined {
  const layout: MascotLayout = art.supported && graphics()
    ? { text: false, cols: compact ? 8 : 10, rows: compact ? 2 : 3 }
    : { text: true, cols: compact ? 12 : 16, rows: compact ? 5 : 6 }
  // Leave at least eight rows to read the conversation in a short split pane.
  if (compact && room - layout.rows < 8) return
  return layout
}

// Eyes, noses and toys must survive in a half cell shared with the coat.
// The extra shading around a full-size eye becomes a single dark dot.
const detail: Record<string, number> = {
  " ": 0, "#": 1, u: 2, z: 2, x: 4, n: 5, p: 6, r: 6, l: 6, j: 6, y: 6, q: 6, C: 6, k: 7,
}

export function mascotCells(sprite: string, cols: 12 | 16) {
  const step = mascotWidth / cols
  const rows = mascotHeight / step
  // Pad the 12-column pose above the ears, keeping the paws on the rim.
  let result = rows % 2 ? " ".repeat(cols) : ""
  for (let row = 0; row < rows; row++) {
    const bottom = Math.floor((row + 1) * step)
    for (let col = 0; col < cols; col++) {
      const right = Math.floor((col + 1) * step)
      let edge = 0
      let outline = "u"
      let space = false
      let ink = " "
      let priority = 0
      for (let y = Math.floor(row * step); y < bottom; y++) {
        for (let x = Math.floor(col * step); x < right; x++) {
          const dot = sprite[y * mascotWidth + x]!
          if (dot === "u" || dot === "z") {
            edge++
            outline = dot
          }
          if (dot === " ") space = true
          const rank = detail[dot] ?? 3
          if (rank > priority) {
            ink = dot
            priority = rank
          }
        }
      }
      if (priority <= 3 && (edge >= 3 || (edge > 0 && space))) ink = outline
      result += ink === "#" ? "w" : ink
    }
  }
  return result
}

function offset(center: number, travel: number) {
  return center + travel * Math.min(32, Math.max(0, center - 2))
}

export class ComposerMascot<Motion extends string> {
  private ticks = 0
  private frame: MascotFrame
  private lane?: { x: number; y: number; center: number }

  constructor(
    private readonly motions: readonly Motion[],
    private readonly first: Motion,
    private readonly render: (motion: Motion, frame: number) => MascotFrame,
  ) {
    this.frame = this.pose()
  }

  private pose() {
    const { motion, frame } = mascotAction(this.motions, this.first, this.ticks)
    return this.render(motion, frame)
  }

  tick(ticks: number, art: WorkspaceGraphic) {
    this.ticks = (this.ticks + ticks) % (mascotFrames * this.motions.length)
    this.frame = this.pose()
    // Moving during paint leaves the old cell preview underneath the new image.
    if (this.lane) {
      const { x, y, center } = this.lane
      art.move(x + Math.round(offset(center, this.frame.travel)), y)
    }
  }

  draw(
    buf: OptimizedBuffer, art: WorkspaceGraphic, background: string, x: number, top: number, width: number, layout: MascotLayout,
  ) {
    const { sprite, travel } = this.frame
    const { cols, rows } = layout
    const center = (width - cols) / 2
    const position = offset(center, travel)
    const col = Math.round(position)
    const y = top - rows
    if (layout.text) {
      this.lane = undefined
      art.hide()
      drawPixelMascot(buf, x + col, y, color(background), mascotCells(sprite, layout.cols), cols)
      return
    }
    this.lane = { x, y, center }
    // Slide within each terminal cell by whole pixels to keep the dots sharp.
    const shift = Math.round((position - col) * 9)
    art.draw(x + col, y, cols, rows, sprite + shift, (ctx, w, h) => {
      const dot = h / mascotHeight
      paintSprite(ctx, sprite, mascotWidth, dot, (w - mascotWidth * dot) / 2 + shift, 0)
    }, background, "pixel")
  }
}
