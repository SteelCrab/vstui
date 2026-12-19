import type { SKRSContext2D } from "@napi-rs/canvas"

/** A compact glass tile with inset light and a white assistant glyph. */
export function glassWelcome(ctx: SKRSContext2D, width: number, height: number, tint: string, rim: string): void {
  const scale = Math.min(width, height) / 96
  ctx.save()
  ctx.translate(width / 2, height / 2)
  ctx.scale(scale, scale)
  ctx.beginPath()
  ctx.roundRect(-42, -42, 84, 84, 23)
  const tile = ctx.createLinearGradient(-35, -44, 21, 46)
  tile.addColorStop(0, "#9ce9ff")
  tile.addColorStop(0.32, tint)
  tile.addColorStop(0.67, "#4165e5")
  tile.addColorStop(1, "#6739cd")
  ctx.fillStyle = tile
  ctx.fill()
  const edge = ctx.createLinearGradient(0, -42, 0, 42)
  edge.addColorStop(0, "#ffffffcc")
  edge.addColorStop(0.5, rim + "44")
  edge.addColorStop(1, rim + "88")
  ctx.strokeStyle = edge
  ctx.lineWidth = 1.3
  ctx.stroke()

  ctx.fillStyle = "#ffffff"
  function sparkle(x: number, y: number, radius: number): void {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(radius, radius)
    ctx.beginPath()
    ctx.moveTo(-0.07, -0.94)
    for (let i = 0; i < 4; i++) {
      ctx.quadraticCurveTo(0, -1.13, 0.07, -0.94)
      ctx.bezierCurveTo(0.22, -0.3, 0.3, -0.22, 0.94, -0.07)
      ctx.rotate(Math.PI / 2)
    }
    ctx.fill()
    ctx.restore()
  }
  sparkle(-5, 5, 23)
  sparkle(16, -17, 10)
  sparkle(-20, -19, 6)
  ctx.restore()
}
