import type { SKRSContext2D } from "@napi-rs/canvas"
import { drawProjectIcon } from "./project-icons"
import type { PickerItem } from "./picker"
import { fitGraphicText, popupFont } from "./workspace-graphic"

/** Keep the original fuzzy indices. Measure whole runs so adjacent letters
 * stay together in proportional fonts and shortcuts never overlap names. */
function matched(ctx: SKRSContext2D, value: string, matches: number[], x: number, y: number, space: number, ink: string, accent: string): number {
  const label = fitGraphicText(ctx, value, space)
  ctx.fillStyle = ink
  ctx.fillText(label, x, y)
  const points = [...label]
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i]!
    if (start >= points.length || (start === points.length - 1 && label !== value)) break
    while (matches[i + 1] === matches[i]! + 1) i++
    const left = ctx.measureText(points.slice(0, start).join("")).width
    const right = ctx.measureText(points.slice(0, matches[i]! + 1).join("")).width
    ctx.fillStyle = accent
    ctx.fillRect(x + left, y + 11, right - left, 1.5)
  }
  return ctx.measureText(label).width
}

export function drawPaletteRow(ctx: SKRSContext2D, item: PickerItem, width: number, y: number,
  selected: boolean, ink: string, muted: string, accent: string): void {
  let end = width - 24
  if (item.rename) {
    ctx.save()
    ctx.translate(width - 31, y)
    ctx.rotate(-Math.PI / 4)
    ctx.lineJoin = "round"
    ctx.strokeStyle = selected ? accent : muted
    ctx.lineWidth = 1.8
    ctx.beginPath()
    ctx.moveTo(-11, 0)
    ctx.lineTo(-6, -3)
    ctx.lineTo(9, -3)
    ctx.lineTo(9, 3)
    ctx.lineTo(-6, 3)
    ctx.closePath()
    ctx.moveTo(5, -3)
    ctx.lineTo(5, 3)
    ctx.stroke()
    ctx.restore()
    end -= 32
  }
  ctx.font = popupFont("detail")
  ctx.textAlign = "right"
  for (const value of [item.group, item.keys]) {
    if (!value) continue
    const size = ctx.measureText(value).width
    if (end - size < width * 0.55) continue
    ctx.fillStyle = value === item.group ? accent : muted
    ctx.fillText(value, end, y)
    end -= size + 20
  }
  ctx.textAlign = "left"
  ctx.font = popupFont("label", selected)
  const left = item.projectMark ? 66 : 24
  if (item.projectMark) drawProjectIcon(ctx, item.projectMark.icon, item.projectMark.color, 36, y, 30)
  const label = item.projectLabel ?? item.label
  const next = left + matched(ctx, label, label === item.label ? item.labelMatches : [], left, y, end - left, ink, accent) + 14
  if (item.detail && end - next > 24) {
    ctx.font = popupFont("detail")
    matched(ctx, item.detail, item.detailMatches ?? [], next, y, end - next, muted, accent)
  }
}
