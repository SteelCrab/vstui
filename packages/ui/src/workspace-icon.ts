import type { Canvas, SKRSContext2D } from "@napi-rs/canvas"
import { ImageRenderable, NativeImage, type OptimizedBuffer, type RenderContext, type Renderable } from "@opentui/core"
import { bake, canvasSize, loadIconMasks, type Mask } from "./activity-icons"
import { animalPortrait, portraits } from "./animal-portrait"
import { iconMask, iconText } from "./agent-icons"
import { text } from "./draw"
import { hasMascotFrame, mascotMask, mascotText } from "./mascot-icons"
import { color, currentTheme } from "./theme"
import { isUsageIcon, usageGlyphs, usageLogo } from "./usage-icons"
import { graphics, WorkspaceGraphic } from "./workspace-graphic"
import type { IconStyle } from "./workspace-layout"

// Keep the same hit targets in text-only terminals.
const sprites = {
  ...usageGlyphs,
  new:   ["  ┃   ", "━━╋━━ ", "  ┃   "],
  chats: [" ╭──╮ ", " │ └┤ ", " ╰──╯ "],
  chat:  ["╭────╮", "│ ▪▪ │", "╰┬───╯"],
  git:   [" ●   ●", " ├───╯", " ●    "],
  host:  ["╭────╮", "│ >_ │", "╰─┴──╯"],
  menu:  ["", "● ● ●", ""],
  send:  ["  ▄▄  ", "▄▀██▀▄", "  ▀▀  "],
  stop:  [" ▄▄▄▄ ", " ████ ", " ▀▀▀▀ "],
  mark:  [" ▄▄      ▄▄ ", " ███▄▄▄▄███ ", "███  ██  ███", "▀██████████▀", "    █▀      "],
}

type IconName = keyof typeof sprites
const small = {
  new: [" ╷  ", "─┼─ "],
  chats: ["╭─╮ ", "↶─╯ "],
  chat: ["╭──╮", "╰┐─╯"],
  git: ["●  ●", "●──╯"],
  host: ["┌──┐", "└┴─┘"],
  menu: ["", "•••"],
}
const large = {
  new: ["   ┃    ", "━━━╋━━━ ", "   ┃    ", "   ╹    "],
  chats: [" ╭────╮ ", " │  │ │ ", " ↶  └─┤ ", " ╰────╯ "],
  chat: ["╭──────╮", "│ ▪  ▪ │", "╰─┐ ┌──╯", "  ╰─╯   "],
  git: [" ●    ● ", " │    │ ", " ├────╯ ", " ●      "],
  host: ["╭──────╮", "│ >_   │", "╰──┬───╯", "  ━┷━   "],
  menu: ["", " ●  ●  ●", "", ""],
}

// Select text artwork only on a style or size change, never for every frame.
const pets = {
  cat: {
    mark: [" ▄▄      ▄▄ ", " ███▄▄▄▄███ ", "███  ██  ███", "▀████▀▀████▀", "   ▀▀▀▀▀▀   "],
    ears: "◢◣",
  },
  puppy: {
    mark: ["   ▄████▄   ", " ▄████████▄ ", "███  ██  ███", "▀ ▀██▀▀██▀ ▀", "    ▀▄▄▀    "],
    ears: "▛▜",
  },
  folded: {
    mark: ["  ▄▄     ▄█ ", " ▄████▄▄███ ", "███  ██  ███", "▀ ▀██▀▀███▀ ", "    ▀▄▄▀    "],
    ears: "▛◣",
  },
}

function textIcon(name: IconName, rows: number, style: IconStyle): string[] {
  if (name === "send" || name === "stop" || isUsageIcon(name)) return sprites[name]
  if (style === "bear" || style === "sheep") {
    if (name === "mark") return portraits[style]
    style = "line"
  }
  if (hasMascotFrame(style)) return mascotText(style, name, rows)
  const pet = style === "cat" || style === "puppy" || style === "folded" ? pets[style] : undefined
  if (name === "mark") return pet?.mark ?? sprites.mark
  const base = (rows === 2 ? small : rows === 4 ? large : sprites)[name]
  if (pet) {
    const ears = pet.ears
    const top = ears[0] + base[0]!.padEnd(rows * 2).slice(1, rows * 2 - 1) + ears[1]
    return [top, ...base.slice(1)]
  }
  if (style === "line") return base.map(line => line.replaceAll("●", "○").replaceAll("▪", "·"))
  if (style === "duo") return base.map(line => line.replaceAll("●", "◉").replaceAll("▪", "▣"))
  return base
}

/** Cache a single image for the icon's current shape, palette and cell aspect. */
export class WorkspaceIcon {
  private mask?: Mask | null
  private cutout?: { ink: string; mask: Mask; icon: Canvas }
  private custom?: string[]
  private variant: IconStyle
  private readonly view?: ImageRenderable
  private readonly logo?: WorkspaceGraphic
  private image?: NativeImage
  private key = ""
  private rows: number
  private cols: number
  private sprite: string[]

  constructor(ctx: RenderContext, private parent: Renderable, private name: IconName, images: boolean) {
    this.variant = name === "send" || name === "stop" ? "line" : "cat"
    this.rows = sprites[name].length
    this.sprite = textIcon(name, this.rows, this.variant)
    this.cols = name === "mark" ? 12 : isUsageIcon(name) ? 2 : 6
    if (!images) return
    if (isUsageIcon(name)) {
      this.logo = new WorkspaceGraphic(ctx, parent, true)
      return
    }
    this.view = new ImageRenderable(ctx, { position: "absolute", left: 0, top: 0, width: this.cols, height: this.rows, fit: "fill" })
    parent.add(this.view)
  }

  style(variant: IconStyle): void {
    if (this.variant === variant) return
    this.variant = variant
    if (this.custom) return
    this.sprite = textIcon(this.name, this.rows, variant)
    this.mask = undefined
    this.key = ""
  }

  resize(rows: number): void {
    if (this.rows === rows || this.name === "mark" || this.name === "send" || this.name === "stop" || isUsageIcon(this.name)) return
    this.rows = rows
    this.cols = 2 * rows
    this.sprite = this.custom ? iconText(this.custom, this.cols, rows) : textIcon(this.name, rows, this.variant)
    if (this.view) {
      this.view.width = this.cols
      this.view.height = this.rows
    }
  }

  draw(buf: OptimizedBuffer, x: number, y: number, ink: string, bg: string, textOnly = false): void {
    const view = this.view
    const name = this.name
    if (isUsageIcon(name)) {
      if (textOnly) this.logo?.hide()
      else if (this.logo?.draw(x, y, this.cols, this.rows, ink, (ctx, w, h) => {
        usageLogo(ctx, name, w / 2, h / 2, ink, Math.min(w, h))
      }, bg)) return
      text(buf, x, y, this.sprite[0]!, this.cols, color(ink), color(bg))
      return
    }
    const custom = name === "send" || name === "stop" ? undefined : currentTheme().icons[name]
    if (custom !== this.custom) {
      this.custom = custom
      this.sprite = custom ? iconText(custom, this.cols, this.rows) : textIcon(this.name, this.rows, this.variant)
      this.mask = undefined
      this.key = ""
    }
    const graphic = !textOnly && view && view.effectiveProtocol !== "blocks"
    const portrait = graphic ? this.portrait() : undefined
    const mask = graphic && !portrait ? this.shape() : null
    const shape = portrait ?? mask
    if (!view || !shape) {
      this.hide()
      this.sprite.forEach((line, i) => text(buf, x, y + i, line, this.cols, color(ink), color(bg)))
      return
    }
    const left = x - this.parent.x
    const top = y - this.parent.y
    if (view.left !== left) view.left = left
    if (view.top !== top) view.top = top
    const { width, height } = canvasSize(shape, this.cols / (this.rows * view.cellAspectRatio))
    const key = [ink, bg, width, height].join(" ")
    if (key !== this.key) {
      const previous = this.image
      if (portrait) {
        const layer = graphics()!.createCanvas(width, height)
        const ctx = layer.getContext("2d")
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(portrait, (width - portrait.width) / 2, (height - portrait.height) / 2)
        this.image = NativeImage.fromRgba(layer.data(), width, height)
      } else if (mask) {
        this.image = NativeImage.fromRgba(bake(mask, ink, bg, width, height), width, height)
      }
      this.key = key
      previous?.dispose()
    }
    if (view.source !== this.image) view.source = this.image
  }

  private portrait(): Canvas | undefined {
    if (!this.custom && (this.name === "mark" || this.name === "chat")) return animalPortrait(this.variant)
  }

  private shape(): Mask | null {
    const { name, custom } = this
    if (isUsageIcon(name)) return null
    if (this.mask === undefined) {
      if (custom) this.mask = iconMask(custom)
      else if (hasMascotFrame(this.variant) && name !== "send" && name !== "stop") this.mask = mascotMask(this.variant, name)
      else {
        const prefix = this.variant === "line" ? "" : this.variant + "-"
        const file = "workspace-" + prefix + name
        this.mask = loadIconMasks([file])?.[file] ?? null
      }
    }
    return this.mask
  }

  /** A transparent cutout lets a grouped control paint a continuous surface
   * behind the same icon used by the vertical sidebar. */
  paint(ctx: SKRSContext2D, x: number, y: number, size: number, ink: string): void {
    const portrait = this.portrait()
    if (portrait) {
      ctx.drawImage(portrait, x - size / 2, y - size / 2, size, size)
      return
    }
    const mask = this.shape()
    const mod = graphics()
    if (!mask || !mod) return
    if (this.cutout?.ink !== ink || this.cutout.mask !== mask) {
      const icon = mod.createCanvas(mask.width, mask.height)
      const brush = icon.getContext("2d")
      const pixels = brush.createImageData(mask.width, mask.height)
      const [r, g, b] = color(ink).toInts()
      mask.alpha.forEach((alpha, i) => {
        pixels.data[i * 4] = r
        pixels.data[i * 4 + 1] = g
        pixels.data[i * 4 + 2] = b
        pixels.data[i * 4 + 3] = alpha
      })
      brush.putImageData(pixels, 0, 0)
      this.cutout = { ink, mask, icon }
    }
    ctx.drawImage(this.cutout.icon, x - size / 2, y - size / 2, size, size)
  }

  hide(): void {
    this.logo?.hide()
    if (this.view?.source) this.view.source = undefined
  }

  dispose(): void {
    this.logo?.dispose()
    this.image?.dispose()
  }
}
