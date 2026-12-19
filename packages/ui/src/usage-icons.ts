import type { SKRSContext2D } from "@napi-rs/canvas"

// The leading space keeps percentages aligned with two-cell graphics.
export const usageGlyphs = {
  claude: [" ✳"],
  antigravity: [" ∧"],
  openai: [" ◎"],
  copilot: [" ⚇"],
  grok: [" ⊘"],
  opencode: [" ▣"],
  minimax: [" ≋"],
  cursor: [" ◩"],
  glm: [" Z"],
  deepseek: [" ◒"],
}
export type UsageIcon = keyof typeof usageGlyphs

export function isUsageIcon(name: string): name is UsageIcon {
  return Object.hasOwn(usageGlyphs, name)
}

export function usageIcon(title: string): UsageIcon | undefined {
  // A profile label after the separator can itself contain a provider name.
  const provider = title.split("·", 1)[0]!
  const name = provider.match(/\b(?:claude|anthropic|antigravity|gemini|openai|codex|copilot|grok|xai|opencode|minimax|cursor|glm|deepseek)\b/i)?.[0].toLowerCase()
  switch (name) {
    case "anthropic": return "claude"
    case "gemini": return "antigravity"
    case "codex": return "openai"
    case "xai": return "grok"
    default: return name && isUsageIcon(name) ? name : undefined
  }
}

const brandColors: Partial<Record<UsageIcon, [string, string]>> = {
  claude: ["#c65230", "#ff916c"],
  antigravity: ["#2163d8", "#78baff"],
  minimax: ["#dc184c", "#ff688e"],
  deepseek: ["#3759de", "#819eff"],
}

export function usageInk(name: UsageIcon, foreground: string, light: boolean): string {
  return brandColors[name]?.[light ? 0 : 1] ?? foreground
}

/** Scalable marks for the account picker, composer and one-row usage bar.
 * All cutouts leave the caller's surface intact, including selected rows. */
export function usageLogo(ctx: SKRSContext2D, name: UsageIcon, x: number, y: number, ink: string, size = 32): void {
  ctx.save()
  ctx.translate(x - size / 2, y - size / 2)
  ctx.scale(size / 24, size / 24)
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  ctx.strokeStyle = ink
  ctx.fillStyle = ink
  ctx.lineWidth = 2
  ctx.beginPath()
  switch (name) {
    case "claude":
      ctx.translate(12, 12)
      ctx.lineWidth = 2.2
      for (let i = 0; i < 12; i++) {
        ctx.moveTo(0, 0)
        ctx.lineTo(i % 3 === 0 ? 0.5 : -0.2, i % 2 === 0 ? 10.7 : 9.4)
        ctx.rotate(Math.PI / 6)
      }
      ctx.stroke()
      break
    case "openai":
      ctx.translate(12, 12)
      ctx.lineWidth = 1.65
      for (let i = 0; i < 6; i++) {
        ctx.beginPath()
        ctx.moveTo(0, 3.12)
        ctx.lineTo(-5.4, 0)
        ctx.arc(0, -5.4, 5.4, Math.PI, Math.PI * 11 / 6)
        ctx.stroke()
        ctx.rotate(Math.PI / 3)
      }
      break
    case "antigravity": {
      if (brandColors.antigravity?.includes(ink)) {
        const gradient = ctx.createLinearGradient(5, 2, 11, 19)
        gradient.addColorStop(0, "#ffb433")
        gradient.addColorStop(0.3, "#ff5457")
        gradient.addColorStop(0.56, "#586df6")
        gradient.addColorStop(1, ink)
        ctx.fillStyle = gradient
      }
      ctx.moveTo(1, 22)
      ctx.bezierCurveTo(6, 17, 6, 1, 12, 1)
      ctx.bezierCurveTo(18, 1, 18, 17, 23, 22)
      ctx.bezierCurveTo(18, 24, 17, 14, 12, 14)
      ctx.bezierCurveTo(7, 14, 6, 24, 1, 22)
      ctx.fill()
      break
    }
    case "grok":
      ctx.lineWidth = 2.4
      ctx.arc(12, 12, 8.3, -0.27, 1.91)
      ctx.moveTo(3.9, 14.2)
      ctx.arc(12, 12, 8.3, 2.87, 5.05)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0.5, 23.5)
      ctx.lineTo(10, 10)
      ctx.lineTo(23.5, 0.5)
      ctx.lineTo(14, 14)
      ctx.fill()
      break
    case "opencode":
      ctx.rect(3, 1, 18, 22)
      ctx.rect(7, 5, 10, 14)
      ctx.fill("evenodd")
      ctx.globalAlpha *= 0.35
      ctx.fillRect(7, 9, 10, 10)
      break
    case "minimax":
      ctx.lineWidth = 1.65
      ctx.moveTo(1, 12)
      ctx.bezierCurveTo(1, 16, 4, 16, 4, 12)
      ctx.lineTo(4, 7)
      ctx.bezierCurveTo(4, 4, 7, 4, 7, 7)
      ctx.lineTo(7, 19)
      ctx.bezierCurveTo(7, 23, 10, 23, 10, 19)
      ctx.lineTo(10, 4)
      ctx.bezierCurveTo(10, 0.5, 14, 0.5, 14, 4)
      ctx.lineTo(14, 19)
      ctx.bezierCurveTo(14, 23, 17, 23, 17, 19)
      ctx.lineTo(17, 7)
      ctx.bezierCurveTo(17, 4, 20, 4, 20, 7)
      ctx.lineTo(20, 12)
      ctx.bezierCurveTo(20, 16, 23, 16, 23, 12)
      ctx.stroke()
      break
    case "cursor":
      ctx.roundRect(0.5, 0.5, 23, 23, 5)
      ctx.moveTo(12, 3)
      ctx.lineTo(20, 7.6)
      ctx.lineTo(20, 16.5)
      ctx.lineTo(12, 21)
      ctx.lineTo(4, 16.5)
      ctx.lineTo(4, 7.6)
      ctx.closePath()
      ctx.moveTo(4, 7.6)
      ctx.lineTo(20, 7.6)
      ctx.lineTo(12, 21)
      ctx.lineTo(12, 12)
      ctx.closePath()
      ctx.fill("evenodd")
      break
    case "copilot":
      ctx.moveTo(2, 10)
      ctx.quadraticCurveTo(1, 2, 12, 2)
      ctx.quadraticCurveTo(23, 2, 22, 10)
      ctx.lineTo(23.5, 12)
      ctx.lineTo(23.5, 17)
      ctx.quadraticCurveTo(12, 27, 0.5, 17)
      ctx.lineTo(0.5, 12)
      ctx.closePath()
      ctx.roundRect(4.5, 4.6, 6.3, 5, 2)
      ctx.roundRect(13.2, 4.6, 6.3, 5, 2)
      ctx.moveTo(5, 17)
      ctx.lineTo(5, 12)
      ctx.quadraticCurveTo(12, 13, 12, 10)
      ctx.quadraticCurveTo(12, 13, 19, 12)
      ctx.lineTo(19, 17)
      ctx.quadraticCurveTo(12, 22, 5, 17)
      ctx.fill("evenodd")
      ctx.beginPath()
      ctx.roundRect(8.3, 13.3, 2, 3.5, 1)
      ctx.roundRect(13.7, 13.3, 2, 3.5, 1)
      ctx.fill()
      break
    case "glm":
      ctx.roundRect(0.5, 0.5, 23, 23, 5)
      ctx.moveTo(4, 5)
      ctx.lineTo(20, 5)
      ctx.lineTo(10, 16)
      ctx.lineTo(20, 16)
      ctx.lineTo(20, 19)
      ctx.lineTo(4, 19)
      ctx.lineTo(14, 8)
      ctx.lineTo(4, 8)
      ctx.fill("evenodd")
      break
    case "deepseek":
      ctx.moveTo(1, 14)
      ctx.bezierCurveTo(1, 6, 8, 5, 13, 9)
      ctx.quadraticCurveTo(15, 11, 17, 12)
      ctx.lineTo(17, 9)
      ctx.quadraticCurveTo(14, 8, 15, 3)
      ctx.quadraticCurveTo(17, 6, 20, 5)
      ctx.lineTo(23.5, 4)
      ctx.quadraticCurveTo(23.5, 10, 20, 10)
      ctx.bezierCurveTo(22, 20, 13, 21, 9, 20)
      ctx.quadraticCurveTo(1, 20, 1, 14)
      ctx.moveTo(3, 13)
      ctx.quadraticCurveTo(4, 8, 9, 13)
      ctx.lineTo(14, 18)
      ctx.quadraticCurveTo(3, 21, 3, 13)
      ctx.moveTo(10.8, 10)
      ctx.arc(10, 10, 0.8, 0, Math.PI * 2)
      ctx.fill("evenodd")
      break
  }
  ctx.restore()
}
