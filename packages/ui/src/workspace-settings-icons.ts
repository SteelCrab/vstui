import type { SKRSContext2D } from "@napi-rs/canvas"
import type { SettingsAction } from "./workspace-settings"

/** Settings pictograms share a 24 px grid. Draw them into the card itself
 * so they stay sharp at the card's resolution and reuse its image cache. */
export function settingsIcon(ctx: SKRSContext2D, action: SettingsAction | "next", x: number, y: number, ink: string): void {
  ctx.save()
  ctx.translate(x - 12, y - 12)
  ctx.strokeStyle = ink
  ctx.lineWidth = 1.8
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  ctx.beginPath()
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
  }
  const circle = (cx: number, cy: number, radius: number) => {
    ctx.moveTo(cx + radius, cy)
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI)
  }
  switch (action) {
    case "customize":
      for (const [knob, row] of [[8, 5], [16, 12], [10, 19]] as const) {
        line(2.5, row, knob - 2.5, row)
        circle(knob, row, 2.5)
        line(knob + 2.5, row, 21.5, row)
      }
      break
    case "theme":
      ctx.moveTo(12, 2.5)
      ctx.bezierCurveTo(6, 2.5, 2, 7, 2, 12.5)
      ctx.bezierCurveTo(2, 18, 6.4, 21.5, 11.5, 21.5)
      ctx.bezierCurveTo(16, 21.5, 11, 15, 16, 15)
      ctx.lineTo(18, 15)
      ctx.bezierCurveTo(24.5, 15, 22.8, 2.5, 12, 2.5)
      circle(6.6, 12.8, 0.9)
      circle(9, 7.9, 0.9)
      circle(14.7, 7.5, 0.9)
      break
    case "themePresets":
      ctx.roundRect(3, 3, 7, 10.5, 1.6)
      ctx.roundRect(14, 3, 7, 6, 1.6)
      ctx.roundRect(3, 17, 7, 4, 1.6)
      ctx.roundRect(14, 12.5, 7, 8.5, 1.6)
      break
    case "agentIcon":
      ctx.moveTo(3, 18)
      ctx.lineTo(16, 5)
      ctx.lineTo(19, 8)
      ctx.lineTo(6, 21)
      ctx.closePath()
      line(12.5, 8.5, 15.5, 11.5)
      for (const [cx, cy, r] of [[6, 6, 3.5], [18.5, 17.5, 2.5]] as const) {
        ctx.moveTo(cx, cy - r)
        ctx.quadraticCurveTo(cx, cy, cx + r, cy)
        ctx.quadraticCurveTo(cx, cy, cx, cy + r)
        ctx.quadraticCurveTo(cx, cy, cx - r, cy)
        ctx.quadraticCurveTo(cx, cy, cx, cy - r)
      }
      break
    case "accounts":
      circle(9, 8, 3.7)
      ctx.moveTo(2.5, 20)
      ctx.bezierCurveTo(2.5, 13, 15.5, 13, 15.5, 20)
      ctx.moveTo(16, 4.7)
      ctx.bezierCurveTo(20, 5.5, 20, 10.5, 16, 11.3)
      ctx.moveTo(17, 15)
      ctx.quadraticCurveTo(21.5, 15.8, 21.5, 20)
      break
    case "provider":
      ctx.roundRect(4, 7, 16, 13, 4)
      line(12, 7, 12, 3)
      line(10, 3, 14, 3)
      line(1.5, 12, 1.5, 15)
      line(22.5, 12, 22.5, 15)
      line(9, 12, 9, 14.5)
      line(15, 12, 15, 14.5)
      break
    case "projects":
      ctx.moveTo(2.5, 7)
      ctx.quadraticCurveTo(2.5, 4, 5.5, 4)
      ctx.lineTo(9, 4)
      ctx.lineTo(12.5, 7)
      ctx.lineTo(18.5, 7)
      ctx.quadraticCurveTo(21.5, 7, 21.5, 10)
      ctx.lineTo(21.5, 17)
      ctx.quadraticCurveTo(21.5, 20, 18.5, 20)
      ctx.lineTo(5.5, 20)
      ctx.quadraticCurveTo(2.5, 20, 2.5, 17)
      ctx.closePath()
      line(2.5, 10.5, 21.5, 10.5)
      break
    case "themeJson":
      for (const s of [-1, 1]) {
        ctx.moveTo(12 + s * 3, 3)
        ctx.bezierCurveTo(12 + s * 10, 3, 12 + s * 4, 12, 12 + s * 10, 12)
        ctx.bezierCurveTo(12 + s * 4, 12, 12 + s * 10, 21, 12 + s * 3, 21)
      }
      circle(12, 9.5, 0.6)
      circle(12, 14.5, 0.6)
      break
    case "editorSettings":
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4
        for (const [angle, radius] of [[-0.27, 7.6], [-0.16, 10], [0.16, 10], [0.27, 7.6]] as const) {
          ctx.lineTo(12 + Math.cos(a + angle) * radius, 12 + Math.sin(a + angle) * radius)
        }
      }
      ctx.closePath()
      circle(12, 12, 3.2)
      break
    case "close":
      line(7.5, 7.5, 16.5, 16.5)
      line(7.5, 16.5, 16.5, 7.5)
      break
    case "next":
      ctx.moveTo(10, 8)
      ctx.lineTo(14, 12)
      ctx.lineTo(10, 16)
      break
  }
  ctx.stroke()
  ctx.restore()
}
