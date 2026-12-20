import type { SKRSContext2D } from "@napi-rs/canvas"
import type { SettingsAction } from "./workspace-settings"

/** The paths use a 24 unit grid, scaled to fill a 36 px settings row. */
export function settingsIcon(ctx: SKRSContext2D, action: SettingsAction | "next" | "gear", x: number, y: number, ink: string): void {
  const size = action === "next" ? 28 : 34
  ctx.save()
  ctx.translate(x - size / 2, y - size / 2)
  ctx.scale(size / 24, size / 24)
  ctx.strokeStyle = ink
  ctx.lineWidth = action === "close" || action === "next" ? 1.9 : 1.65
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
    case "automaticUpdates":
      ctx.moveTo(3, 11)
      ctx.bezierCurveTo(4, 2, 15, 0, 20, 8)
      line(20, 8, 20, 3)
      line(20, 8, 15, 8)
      ctx.moveTo(21, 13)
      ctx.bezierCurveTo(20, 22, 9, 24, 4, 16)
      line(4, 16, 4, 21)
      line(4, 16, 9, 16)
      break
    case "updateNow":
      line(12, 2, 12, 15)
      line(7, 10, 12, 15)
      line(12, 15, 17, 10)
      ctx.moveTo(3, 15)
      ctx.lineTo(3, 20)
      ctx.lineTo(21, 20)
      ctx.lineTo(21, 15)
      break
    case "showMachines":
      ctx.roundRect(2, 3, 20, 14, 2.5)
      line(12, 17, 12, 21)
      line(7, 21, 17, 21)
      line(6, 8, 8, 10)
      line(8, 10, 6, 12)
      line(11, 12, 15, 12)
      break
    case "context":
      circle(12, 12, 9)
      line(12, 3, 12, 12)
      line(12, 12, 21, 12)
      break
    case "groupChats":
      ctx.roundRect(2, 2.5, 11, 5, 1.5)
      line(5, 7.5, 5, 19)
      line(5, 13, 10, 13)
      line(5, 19, 10, 19)
      ctx.roundRect(10, 11, 12, 4, 1.5)
      ctx.roundRect(10, 17, 12, 4, 1.5)
      break
    case "dock":
      ctx.roundRect(1.5, 5.5, 21, 13, 5)
      ctx.roundRect(5, 10, 2.5, 4, 1)
      ctx.roundRect(10.5, 9, 2.5, 5, 1)
      line(16.25, 9, 16.25, 15)
      circle(19, 12, 0.6)
      break
    case "language":
      circle(12, 12, 9.5)
      ctx.moveTo(16, 12)
      ctx.ellipse(12, 12, 4, 9.5, 0, 0, 2 * Math.PI)
      line(2.5, 12, 21.5, 12)
      break
    case "font":
      line(2, 20, 8, 4)
      line(8, 4, 14, 20)
      line(4, 15, 12, 15)
      line(14, 10, 22, 10)
      line(18, 10, 18, 20)
      line(16, 20, 20, 20)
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
    case "themeColors":
      circle(12, 8, 5.8)
      circle(7.8, 15.5, 5.8)
      circle(16.2, 15.5, 5.8)
      break
    case "agentTheme":
      ctx.moveTo(12, 2)
      for (const [x, y] of [[22, 12], [12, 22], [2, 12], [12, 2]] as const) ctx.quadraticCurveTo(12, 12, x, y)
      line(19, 2, 19, 7)
      line(16.5, 4.5, 21.5, 4.5)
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
    case "welcome":
      circle(12, 12, 9.5)
      ctx.moveTo(8.5, 9.5)
      ctx.bezierCurveTo(8.5, 5, 15.5, 5, 15.5, 9.5)
      ctx.bezierCurveTo(15.5, 12, 12, 11.8, 12, 14.2)
      circle(12, 17.4, 0.45)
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
    case "layouts":
      ctx.roundRect(2, 3.5, 20, 17, 2.5)
      line(9, 3.5, 9, 20.5)
      line(9, 12, 22, 12)
      break
    case "gear":
    case "advanced":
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
      line(6.5, 6.5, 17.5, 17.5)
      line(6.5, 17.5, 17.5, 6.5)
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
