import type { SKRSContext2D } from "@napi-rs/canvas"
import { chars } from "./draw"
import { font, roundedBox } from "./workspace-graphic"

const badgeColors = ["#7143b2", "#1b669e", "#a5386a", "#9a4c16", "#126a5b", "#53622b", "#4e52ac", "#a3393e"]

export function accountInitial(label: string): string {
  const first = chars(label.trim())[0] ?? ""
  return chars(first.toUpperCase())[0] ?? ""
}

/** A rename changes the initial but keeps the local profile's color. The system default has no badge. */
export function accountBadge(ctx: SKRSContext2D, x: number, y: number, id: string, label: string, background: string, size = 16): void {
  if (!id) return
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0
  const radius = size / 2
  ctx.save()
  roundedBox(ctx, x - radius - 1.5, y - radius - 1.5, size + 3, size + 3, radius + 1.5, background)
  roundedBox(ctx, x - radius, y - radius, size, size, radius, badgeColors[hash % badgeColors.length]!)
  ctx.font = font(size * 0.62, 700, { scale: 100, family: undefined })
  ctx.textAlign = "center"
  ctx.fillStyle = "#ffffff"
  ctx.fillText(accountInitial(label), x, y + 0.5, size * 0.76)
  ctx.restore()
}
