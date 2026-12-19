import type { OptimizedBuffer } from "@opentui/core"
import { color } from "./theme"
import { drawPixelMascot, mascotFrames, mascotHeight, mascotWidth, paintSprite, type MascotFrame } from "./pixel-mascot"
import { mascotAction } from "./mascot-motion"
import { graphics, type WorkspaceGraphic } from "./workspace-graphic"

type MascotLayout = { cols: number; rows: number; block: 0 | 3 | 4 }

export function mascotLayout(art: WorkspaceGraphic, compact: boolean, room: number): MascotLayout | undefined {
  const block = art.supported && graphics() ? 0 : compact ? 4 : 3
  const cols = block ? mascotWidth / block : compact ? 8 : 10
  const rows = block ? Math.ceil(mascotHeight / (2 * block)) : compact ? 2 : 3
  // Leave at least eight rows to read the conversation in a short split pane.
  if (compact && room - rows < 8) return
  return { cols, rows, block }
}

/** Pool into half cells. Each open eye and the nose have a dark anchor ("k")
 * that stays visible even when the coat fills the rest of the cell. */
export function mascotCells(sprite: string, block: 3 | 4) {
  const counts = new Uint8Array(128)
  const count = (ink: string) => counts[ink.charCodeAt(0)]!
  // Pad above the ears so an odd number of half cells still lands on the rim.
  let result = (mascotHeight / block) % 2 ? " ".repeat(mascotWidth / block) : ""
  for (let y = 0; y < mascotHeight; y += block) {
    for (let x = 0; x < mascotWidth; x += block) {
      counts.fill(0)
      let ink = " "
      let most = 0
      let accent = ""
      for (let j = y; j < y + block; j++) {
        for (let i = x; i < x + block; i++) {
          const at = j * mascotWidth + i
          const color = sprite[at]!
          const frequency = ++counts[sprite.charCodeAt(at)]!
          if (color === "n" || color === "k" || color === "#") continue
          if ("prljyq".includes(color)) accent = color
          if (frequency > most) {
            ink = color
            most = frequency
          }
        }
      }
      if (count("k")) ink = "k"
      else if (accent) ink = accent
      else if (count("n") >= 2) ink = "n"
      else if (count("x") >= 3) ink = "x"
      else if (count("u") && count(" ")) ink = "u"
      result += ink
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
    const { cols, rows, block } = layout
    const center = (width - cols) / 2
    const position = offset(center, travel)
    const col = Math.round(position)
    const y = top - rows
    if (block) {
      this.lane = undefined
      art.hide()
      drawPixelMascot(buf, x + col, y, color(background), mascotCells(sprite, block), cols)
      return
    }
    this.lane = { x, y, center }
    // Carry the subcell part of a slow walk inside the image at half-pixel resolution.
    const shift = Math.round((position - col) * 18) / 2
    art.draw(x + col, y, cols, rows, sprite + shift, (ctx, w, h) => {
      const dot = h / mascotHeight
      paintSprite(ctx, sprite, mascotWidth, dot, (w - mascotWidth * dot) / 2 + shift, 0)
    }, background)
  }
}
