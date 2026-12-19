import type { SKRSContext2D } from "@napi-rs/canvas"

export function workspaceSymbol(ctx: SKRSContext2D, kind: "chats" | "git" | "menu" | "details" | "refresh" | "voice" | "recording" | "approval", x: number, y: number, ink: string): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.lineWidth = 2
  ctx.strokeStyle = ctx.fillStyle = ink
  ctx.lineCap = ctx.lineJoin = "round"
  ctx.beginPath()
  switch (kind) {
    case "chats":
      ctx.arc(0, 0, 9, Math.PI, 2.77 * Math.PI)
      ctx.moveTo(-9, -6)
      ctx.lineTo(-9, 0)
      ctx.lineTo(-4, 0)
      ctx.moveTo(0, -4)
      ctx.lineTo(0, 0)
      ctx.lineTo(4, 2)
      break
    case "git":
      for (const [cx, cy] of [[-5, -7], [-5, 7], [6, -4]] as const) {
        ctx.moveTo(cx + 2.5, cy)
        ctx.arc(cx, cy, 2.5, 0, 2 * Math.PI)
      }
      ctx.moveTo(-5, -4.5)
      ctx.lineTo(-5, 4.5)
      ctx.bezierCurveTo(-5, 0, 6, 4, 6, -1.5)
      break
    case "menu":
      for (const dx of [-7, 0, 7]) {
        ctx.moveTo(dx + 2.2, 0)
        ctx.arc(dx, 0, 2.2, 0, 2 * Math.PI)
      }
      ctx.fill()
      break
    case "details":
      ctx.roundRect(-10, -9, 20, 18, 3)
      ctx.moveTo(-3, -9)
      ctx.lineTo(-3, 9)
      break
    case "voice":
      ctx.roundRect(-4, -11, 8, 14, 4)
      ctx.moveTo(8, -1)
      ctx.arc(0, -1, 8, 0, Math.PI)
      ctx.moveTo(0, 7)
      ctx.lineTo(0, 11)
      ctx.moveTo(-4, 11)
      ctx.lineTo(4, 11)
      break
    case "recording":
      ctx.roundRect(-7, -7, 14, 14, 3)
      ctx.fill()
      break
    case "approval":
      ctx.moveTo(0, -11)
      ctx.quadraticCurveTo(5, -8, 9, -8)
      ctx.lineTo(9, -1)
      ctx.quadraticCurveTo(9, 7, 0, 11)
      ctx.quadraticCurveTo(-9, 7, -9, -1)
      ctx.lineTo(-9, -8)
      ctx.quadraticCurveTo(-5, -8, 0, -11)
      ctx.moveTo(-3, 0)
      ctx.lineTo(-1, 2)
      ctx.lineTo(4, -3)
      break
    case "refresh":
      ctx.arc(0, 0, 9, 0.13, 1.8 * Math.PI)
      ctx.moveTo(8, -11)
      ctx.lineTo(8, -5)
      ctx.lineTo(2, -5)
      break
  }
  if (kind !== "menu") ctx.stroke()
  ctx.restore()
}
