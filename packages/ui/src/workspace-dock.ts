import type { SKRSContext2D } from "@napi-rs/canvas"
import { color, currentTheme, theme } from "./theme"
import { accentColor } from "./chat-appearance"
import { roundedBox, type WorkspaceGraphic } from "./workspace-graphic"
import type { WorkspaceIcon } from "./workspace-icon"
import { navActions, type Appearance, type NavAction } from "./workspace-layout"
import { settingsIcon } from "./workspace-settings-icons"

export function dockLayout(width: number, height: number, appearance: Appearance) {
  const count = navActions.length + 2 // Explorer and Settings are Dock shortcuts.
  const pad = width >= 48 ? 3 : width >= 30 ? 2 : 0
  const divider = width >= 42 ? 2 : width > count ? 1 : 0
  const max = Math.max(1, Math.floor((width - 2 * pad - divider) / count))
  const capacity = height < 15 ? 1 : height < 22 ? 2 : height < 30 ? 3 : 4
  const size = Math.max(1, Math.min(appearance.dockSize ?? appearance.iconSize, capacity, Math.floor((max - 1) / 2)))
  const step = Math.min(max, size * 2 + 1 + (appearance.dockGap ?? appearance.iconGap))
  const rows = size === 1 ? (height < 12 ? 1 : 3) : size + 2
  const cols = Math.min(width, 2 * pad + divider + step * count)
  const free = width - cols
  const left = appearance.dockAlign === "left" ? 0 : appearance.dockAlign === "right" ? free : Math.floor(free / 2)
  return { size, step, pad, divider, rows, cols, left }
}

export type DockLayout = ReturnType<typeof dockLayout>
export type DockButton = {
  action: NavAction | "tree" | "settings"; left: number; active: boolean; hover: boolean; badge: number; ink: string
  icon?: WorkspaceIcon
}

function neutral(hex: string): boolean {
  const [r, g, b] = color(hex).toInts()
  return r === g && g === b
}

/** The selected tile may be almost white in a dark theme or black in a light one. */
function selectedInk(accent: string): string {
  const [r, g, b] = color(accent).toInts()
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) > 0.2 ? "#101010" : "#ffffff"
}

function tile(ctx: SKRSContext2D, button: DockButton, side: number, accent: string, glass?: string): string {
  const half = side / 2
  ctx.save()
  roundedBox(ctx, -half, -half, side, side, side * 0.26, accent + (button.active ? "ff" : button.hover ? "32" : "18"))
  if (glass) {
    const shine = ctx.createLinearGradient(0, -half, 0, half)
    shine.addColorStop(0, glass + (button.active ? "35" : "26"))
    shine.addColorStop(0.55, glass + "00")
    shine.addColorStop(1, "#00000010")
    ctx.fillStyle = shine
    ctx.fill()
  }
  if (button.hover && button.active) {
    ctx.fillStyle = "#ffffff1f"
    ctx.fill()
  }
  ctx.strokeStyle = glass ? glass + "59" : accent + (button.active ? "80" : "22")
  ctx.lineWidth = 0.9
  ctx.stroke()
  ctx.restore()
  return button.active ? selectedInk(accent) : button.ink
}

function conversation(ctx: SKRSContext2D, size: number, ink: string): void {
  ctx.save()
  ctx.scale(size / 24, size / 24)
  ctx.translate(-12, -12)
  ctx.strokeStyle = ink
  ctx.lineWidth = 1.65
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  ctx.beginPath()
  ctx.moveTo(6, 2.5)
  ctx.lineTo(12.5, 2.5)
  ctx.arcTo(17, 2.5, 17, 7, 4.5)
  ctx.lineTo(17, 9)
  ctx.arcTo(17, 13.5, 12.5, 13.5, 4.5)
  ctx.lineTo(8, 13.5)
  ctx.lineTo(4, 16.5)
  ctx.lineTo(4, 13)
  ctx.quadraticCurveTo(1.5, 12, 1.5, 9)
  ctx.lineTo(1.5, 7)
  ctx.arcTo(1.5, 2.5, 6, 2.5, 4.5)
  ctx.moveTo(20, 8.5)
  ctx.quadraticCurveTo(22.5, 9.5, 22.5, 12.5)
  ctx.lineTo(22.5, 14.5)
  ctx.quadraticCurveTo(22.5, 17.5, 20, 18.5)
  ctx.lineTo(20, 22)
  ctx.lineTo(16, 19)
  ctx.lineTo(13, 19)
  ctx.quadraticCurveTo(10.5, 19, 9.5, 16.75)
  ctx.stroke()
  ctx.fillStyle = ink
  for (const x of [5.8, 9.25, 12.7]) {
    ctx.beginPath()
    ctx.arc(x, 8, 1, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

/** Bake the capsule, separator and icon cutouts together. Coordinates in
 * cells are shared by the image, CLI fallback and mouse targets. */
export function paintDock(
  layer: WorkspaceGraphic, x: number, y: number, box: DockLayout, buttons: DockButton[], appearance: Appearance,
): void {
  const { workspace: p, icons, type } = currentTheme()
  const light = type === "light"
  const outside = p["chat.background"] ?? theme.bg
  const surface = p["sidebar.background"] ?? theme.panel
  const accent = p["sidebar.activeIcon"] ?? accentColor(appearance.accent)
  const badge = p["sidebar.badge"] ?? accent
  const line = p["sidebar.icon"] ?? theme.dim
  // A gray palette can inherit blue reflections from Liquid Glass Dark.
  const glass = p.glass && ([outside, surface, line, accent].every(neutral) ? "#ffffff" : p.glass)
  const bubbles = !icons.chat && (appearance.iconStyles?.chat ?? appearance.iconStyle) === "line"
  const key = JSON.stringify([type, outside, surface, accent, badge, glass, line, box,
    appearance.iconOrder, appearance.iconStyle, appearance.iconStyles, icons,
    buttons.map(({ active, hover, badge, ink }) => [active, hover, badge, ink])])

  layer.draw(x, y, box.cols, box.rows, key, (ctx, w, h) => {
    const side = Math.min(box.size * 16 + 2, box.step * 9 - 8)
    const inset = Math.max(5, box.pad * 9 + (box.step * 9 - side) / 2 - 13)
    const top = (h - side) / 2 - 12
    const cy = h / 2 - 3
    const radius = side * 0.26 + 10
    ctx.save()
    ctx.shadowColor = light ? "#00000018" : "#00000040"
    ctx.shadowOffsetY = 1.5
    ctx.shadowBlur = 4
    roundedBox(ctx, inset, top, w - inset * 2, side + 24, radius, surface + "dc")
    ctx.shadowColor = "transparent"
    const sheen = ctx.createLinearGradient(0, top, 0, h - top)
    sheen.addColorStop(0, (glass ?? "#ffffff") + (light ? "5c" : "19"))
    sheen.addColorStop(0.54, "#ffffff06")
    sheen.addColorStop(1, (glass ?? line) + (glass ? "16" : "0a"))
    ctx.fillStyle = sheen
    ctx.fill()
    ctx.strokeStyle = glass ? glass + "54" : line + "2b"
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.restore()
    const dividerX = (box.pad + box.step * (buttons.length - 2) + box.divider / 2) * 9
    roundedBox(ctx, dividerX - 0.7, cy - side * 0.37, 1.4, side * 0.8, 0.7, line + "49")
    for (const button of buttons) {
      const cx = (button.left + box.step / 2) * 9
      const tileSize = button.hover ? side + 2 : side
      const d = tileSize * 0.69
      ctx.save()
      ctx.translate(cx, cy - (button.hover ? 2 : 0))
      const ink = type === "hc" ? button.ink : tile(ctx, button, tileSize, accent, glass)
      if (button.action === "chat" && bubbles) conversation(ctx, d, ink)
      else if (button.icon) button.icon.paint(ctx, 0, 0, d, ink)
      else {
        ctx.save()
        ctx.scale(d / 34, d / 34)
        settingsIcon(ctx, button.action === "tree" ? "projects" : "gear", 0, 0, ink)
        ctx.restore()
      }
      if (button.badge) {
        const bx = tileSize * 0.39
        const by = -tileSize * 0.39
        roundedBox(ctx, bx - 9, by - 8, 18, 16, 8, badge)
        ctx.font = "700 10px system-ui, sans-serif"
        ctx.fillStyle = outside
        ctx.textAlign = "center"
        ctx.fillText(String(button.badge), bx, by, 15)
      }
      ctx.restore()
      if (button.active) roundedBox(ctx, cx - 2.5, cy + side / 2 + 5, 5, 5, 2.5, button.ink)
    }
  }, outside)
}
