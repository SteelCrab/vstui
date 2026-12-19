import type { OptimizedBuffer } from "@opentui/core"
import { color } from "./theme"
import { drawPixelMascot, paintSprite } from "./pixel-mascot"
import { puppyAction, puppyCycle, puppyFrame, puppyHeight, puppyWidth, type PuppyMotion } from "./pixel-puppy"
import { graphics, type WorkspaceGraphic } from "./workspace-graphic"

type PuppyLayout = { cols: number; rows: number; block: 0 | 2 | 3 }

export function puppyLayout(art: WorkspaceGraphic, compact: boolean, width: number, room: number): PuppyLayout | undefined {
  const small = compact || width < puppyWidth / 2 + 4 || room < puppyHeight / 4
  const block = art.supported && graphics() ? 0 : small ? 3 : 2
  const cols = block ? puppyWidth / block : 12
  const rows = block ? puppyHeight / block / 2 : compact ? 3 : 4
  // Leave at least eight rows to read the conversation in a short split pane.
  if (compact && room - rows < 8) return
  return { cols, rows, block }
}

/** Pool the sprite into half cells. Keep thin eyelids, the coat outline and
 * small floating toys visible even when they aren't the dominant color. */
export function puppyCells(sprite: string, block: 2 | 3) {
  const counts = new Uint8Array(128)
  let result = ""
  for (let y = 0; y < puppyHeight; y += block) {
    for (let x = 0; x < puppyWidth; x += block) {
      counts.fill(0)
      let ink = " "
      let most = 0
      let edge = false
      let empty = false
      let pupil = false
      let dark = 0
      let accent = ""
      for (let j = y; j < y + block; j++) {
        for (let i = x; i < x + block; i++) {
          const at = j * puppyWidth + i
          const color = sprite[at]!
          if (color === "u") edge = true
          if (color === " ") empty = true
          if (color === "n" || color === "k" || color === "#") {
            dark++
            if (color === "k") pupil = true
            continue
          }
          if ("prljyq".includes(color)) accent = color
          const count = ++counts[sprite.charCodeAt(at)]!
          if (count > most) {
            ink = color
            most = count
          }
        }
      }
      if (dark >= block + 1 || (!pupil && dark >= block)) ink = pupil ? "k" : "n"
      else if (accent) ink = accent
      else if (edge && empty) ink = "u"
      result += ink
    }
  }
  return result
}

function pose(first: PuppyMotion, ticks: number) {
  const action = puppyAction(first, ticks)
  return puppyFrame(action.motion, action.frame)
}

function offset(center: number, travel: number) {
  return center + travel * Math.min(32, Math.max(0, center - 2))
}

export class ComposerPuppy {
  private ticks = 0
  private frame: ReturnType<typeof puppyFrame>
  private lane?: { x: number; y: number; center: number }

  constructor(private readonly first: PuppyMotion) {
    this.frame = pose(first, 0)
  }

  tick(ticks: number, art: WorkspaceGraphic) {
    this.ticks = (this.ticks + ticks) % puppyCycle
    this.frame = pose(this.first, this.ticks)
    // Moving during paint leaves the old cell preview underneath the new image.
    if (this.lane) {
      const { x, y, center } = this.lane
      art.move(x + Math.round(offset(center, this.frame.travel)), y)
    }
  }

  draw(
    buf: OptimizedBuffer, art: WorkspaceGraphic, background: string, x: number, top: number, width: number, layout: PuppyLayout,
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
      drawPixelMascot(buf, x + col, y, color(background), puppyCells(sprite, block), cols)
      return
    }
    this.lane = { x, y, center }
    // Carry the subcell part of a slow walk inside the image at half-pixel resolution.
    const shift = Math.round((position - col) * 18) / 2
    art.draw(x + col, y, cols, rows, sprite + shift, (ctx, w, h) => {
      const dot = h / puppyHeight
      paintSprite(ctx, sprite, puppyWidth, dot, (w - puppyWidth * dot) / 2 + shift, 0)
    }, background)
  }
}
