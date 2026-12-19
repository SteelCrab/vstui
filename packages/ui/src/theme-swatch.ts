import type { Canvas, SKRSContext2D } from "@napi-rs/canvas"
import { bake, loadIconMasks } from "./activity-icons"
import type { LoadedTheme } from "./color-theme"
import { animalPortrait } from "./animal-portrait"
import { hasMascotFrame, mascotMask } from "./mascot-icons"
import type { themePresets } from "./theme-presets"
import { graphics, surfaceBox } from "./workspace-graphic"
import type { IconStyle } from "./workspace-layout"

export type ThemeSwatch = {
  style: IconStyle
  colors: [background: string, bubble: string, accent: string, secondary: string]
  border: string
  glass?: string
}

export function themeSwatch(preset: ReturnType<typeof themePresets>[number]): ThemeSwatch {
  const c = preset.colors
  return {
    style: preset.appearance.iconStyle,
    colors: [c["vstui.chat.background"], c["vstui.chat.userBackground"], c["vstui.accent"], c["vstui.chat.tool"]],
    border: c["vstui.border"],
    glass: c["vstui.glass"],
  }
}

export function activeSwatch({ workspace: p, colors }: LoadedTheme, style: IconStyle, accent: string): ThemeSwatch {
  return {
    style,
    colors: [p["chat.background"] ?? colors.bg, p["chat.userBackground"] ?? colors.treeSelected, accent, p["chat.tool"] ?? colors.dim],
    border: p.border ?? colors.border,
    glass: p.glass,
  }
}

// Reuse the workspace artwork. The picker can repaint on every mouse move.
const previews = new Map<string, Canvas>()
function preview({ style, colors: [bg, , ink] }: ThemeSwatch): Canvas | undefined {
  const portrait = animalPortrait(style)
  if (portrait) return portrait
  const key = [style, bg, ink].join(":")
  const cached = previews.get(key)
  if (cached) return cached
  const mod = graphics()
  if (!mod) return
  const name = style === "line" ? "workspace-chat"
    : style === "solid" || style === "duo" ? "workspace-" + style + "-chat"
    : "workspace-" + style + "-mark"
  const mask = hasMascotFrame(style) ? mascotMask(style, "mark") : loadIconMasks([name])?.[name]
  if (!mask) return
  const { width, height } = mask
  const icon = mod.createCanvas(width, height)
  const ctx = icon.getContext("2d")
  const pixels = ctx.createImageData(width, height)
  pixels.data.set(bake(mask, ink, bg, width, height))
  ctx.putImageData(pixels, 0, 0)
  // Custom colors can produce an unbounded number of different bitmaps.
  if (previews.size >= 64) previews.delete(previews.keys().next().value!)
  previews.set(key, icon)
  return icon
}

/** Paint inside the supplied row without consulting the active theme. */
export function drawThemeSwatch(ctx: SKRSContext2D, swatch: ThemeSwatch, x: number, y: number, width: number, height: number): void {
  if (width < 48 || height < 8) return
  const icon = swatch.glass ? undefined : preview(swatch)
  const size = Math.min(34, height - 2, width / 3)
  const cy = y + height / 2
  const left = x + size + 5
  const step = (width - size - 5) / 4
  const radius = Math.min(12, height / 3, (step - 2) / 2)
  ctx.save()
  ctx.strokeStyle = swatch.border
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x + 1, cy - size / 2, size, size, size / 3)
  ctx.fillStyle = swatch.colors[0]
  ctx.fill()
  ctx.stroke()
  if (swatch.glass) {
    const side = size * 0.64
    const start = x + 1 + size * 0.08
    const top = cy - size * 0.42
    ctx.fillStyle = swatch.colors[2]
    ctx.beginPath()
    ctx.arc(start + side * 0.5, top + side * 0.5, side / 2, 0, Math.PI * 2)
    ctx.fill()
    surfaceBox(ctx, start + size * 0.2, top + size * 0.2, side, side, 5, swatch.colors[1] + "be", swatch.glass)
  } else if (icon) {
    const edge = size * 0.82
    ctx.drawImage(icon, x + 1 + (size - edge) / 2, cy - edge / 2, edge, edge)
  }
  swatch.colors.forEach((value, i) => {
    ctx.fillStyle = value
    ctx.beginPath()
    ctx.arc(left + (i + 0.5) * step, cy, radius, 0, Math.PI * 2)
    ctx.fill()
    if (i < 2) ctx.stroke()
  })
  ctx.restore()
}
