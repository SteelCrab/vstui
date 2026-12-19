import { ImageRenderable, NativeImage, type OptimizedBuffer, type RenderContext, type Renderable } from "@opentui/core"
import { bake, canvasSize, loadIconMasks, type Mask } from "./activity-icons"
import { iconMask, iconText } from "./agent-icons"
import { text } from "./draw"
import { color, currentTheme } from "./theme"
import { isUsageIcon, usageGlyphs, usageMask } from "./usage-icons"
import type { IconStyle } from "./workspace-layout"

// Keep the same hit targets in text-only terminals.
const sprites = {
  ...usageGlyphs,
  new:   ["  ┃   ", "━━╋━━ ", "  ┃   "],
  chats: [" ╭──╮ ", " │ └┤ ", " ╰──╯ "],
  chat:  ["╭────╮", "│ ▪▪ │", "╰┬───╯"],
  git:   [" ●   ●", " ├───╯", " ●    "],
  menu:  ["", "● ● ●", ""],
  send:  ["  ▄▄  ", "▄▀██▀▄", "  ▀▀  "],
  stop:  [" ▄▄▄▄ ", " ████ ", " ▀▀▀▀ "],
  mark:  ["   ▀▄  ▄▀   ", " ▄████████▄ ", "███  ██  ███", "▀██████████▀", "    █▀      "],
}

type IconName = keyof typeof sprites
const small = {
  new: [" ╷  ", "─┼─ "],
  chats: ["╭─╮ ", "↶─╯ "],
  chat: ["╭──╮", "╰┐─╯"],
  git: ["●  ●", "●──╯"],
  menu: ["", "•••"],
}
const large = {
  new: ["   ┃    ", "━━━╋━━━ ", "   ┃    ", "   ╹    "],
  chats: [" ╭────╮ ", " │  │ │ ", " ↶  └─┤ ", " ╰────╯ "],
  chat: ["╭──────╮", "│ ▪  ▪ │", "╰─┐ ┌──╯", "  ╰─╯   "],
  git: [" ●    ● ", " │    │ ", " ├────╯ ", " ●      "],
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
  private custom?: string[]
  private variant: IconStyle
  private readonly view?: ImageRenderable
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
    const custom = this.name === "send" || this.name === "stop" || isUsageIcon(this.name) ? undefined : currentTheme().icons[this.name]
    if (custom !== this.custom) {
      this.custom = custom
      this.sprite = custom ? iconText(custom, this.cols, this.rows) : textIcon(this.name, this.rows, this.variant)
      this.mask = undefined
      this.key = ""
    }
    if (view && view.effectiveProtocol !== "blocks" && this.mask === undefined) {
      const prefix = this.variant === "line" ? "" : this.variant + "-"
      const file = "workspace-" + prefix + this.name
      this.mask = isUsageIcon(this.name) ? usageMask(this.name) : custom ? iconMask(custom) : loadIconMasks([file])?.[file] ?? null
    }
    const mask = this.mask
    if (textOnly || !view || !mask || view.effectiveProtocol === "blocks") {
      this.hide()
      this.sprite.forEach((line, i) => text(buf, x, y + i, line, this.cols, color(ink), color(bg)))
      return
    }
    const left = x - this.parent.x
    const top = y - this.parent.y
    if (view.left !== left) view.left = left
    if (view.top !== top) view.top = top
    const { width, height } = canvasSize(mask, this.cols / (this.rows * view.cellAspectRatio))
    const key = [ink, bg, width, height].join(" ")
    if (key !== this.key) {
      const previous = this.image
      this.image = NativeImage.fromRgba(bake(mask, ink, bg, width, height), width, height)
      this.key = key
      previous?.dispose()
    }
    if (view.source !== this.image) view.source = this.image
  }

  hide(): void {
    if (this.view?.source) this.view.source = undefined
  }

  dispose(): void {
    this.image?.dispose()
  }
}
