import type { SKRSContext2D } from "@napi-rs/canvas"
import type { Chat } from "./agent-workspace"
import { currentLocale, t } from "./l10n"

type Usage = Chat["contextUsage"]

/** The sum of input and output across a turn isn't the size of the final context. */
export function contextRatio(usage: Usage): number | undefined {
  if (!usage || usage.turnOnly || !Number.isSafeInteger(usage.used) || usage.used < 0) return
  const { limit } = usage
  if (limit && limit > 0 && Number.isSafeInteger(limit)) return usage.used / limit
}

export function contextPercent(ratio: number | undefined): string {
  if (ratio === undefined) return ""
  if (ratio > 0 && ratio < 0.01) return "<1%"
  if (ratio > 0.99 && ratio < 1) return ">99%"
  return Math.round(ratio * 100) + "%"
}

/** Keep the last measured token count visible when the CLI omits its limit. */
export function contextLabel(usage: Usage): string {
  const percent = contextPercent(contextRatio(usage))
  if (percent) return percent
  if (!usage || usage.turnOnly || !Number.isSafeInteger(usage.used) || usage.used < 0) return ""
  const size = usage.used
  if (size < 1000) return String(size)
  if (size < 1_000_000) return Math.floor(size / 1000) + "k"
  return Math.floor(size / 1_000_000) + "M"
}

export function contextDetails(usage: Usage, modelWindow?: number) {
  const ratio = contextRatio(usage)
  const count = (n: number) => n.toLocaleString(currentLocale())
  const measured = usage && !usage.turnOnly && Number.isSafeInteger(usage.used) && usage.used >= 0
  // A catalog limit cannot serve as the denominator for a live percentage.
  const limit = usage?.turnOnly && usage.limit && usage.limit > 0 && Number.isSafeInteger(usage.limit) ? usage.limit : modelWindow
  if (!measured && limit && limit > 0 && Number.isSafeInteger(limit)) {
    return { label: t("Model limit"), tokens: t("{0} tokens", count(limit)), ratio: undefined, percent: "" }
  }
  const tokens = !measured ? t("Not reported by CLI")
    : ratio === undefined ? t("{0} tokens", count(usage.used))
    : t("{0} of {1} tokens", count(usage.used), count(usage.limit!))
  return { label: t("Context Usage"), tokens, ratio, percent: contextPercent(ratio) }
}

export function drawContextRing(ctx: SKRSContext2D, x: number, y: number, radius: number, ink: string, ratio?: number): void {
  ctx.save()
  ctx.strokeStyle = ink
  ctx.lineWidth = 2.6
  const start = -Math.PI / 2
  ctx.beginPath()
  ctx.arc(x, y, radius, start, start + Math.PI * 2)
  if (ratio === undefined) {
    ctx.setLineDash([Math.PI * radius / 6, Math.PI * radius / 12])
    ctx.stroke()
  } else {
    ctx.globalAlpha = 0.24
    ctx.stroke()
    if (ratio > 0) {
      ctx.globalAlpha = 1
      ctx.beginPath()
      ctx.arc(x, y, radius, start, start + Math.PI * 2 * Math.min(1, ratio))
      ctx.stroke()
    }
  }
  ctx.restore()
}
