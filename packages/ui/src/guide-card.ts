import type { SKRSContext2D } from "@napi-rs/canvas"
import { fit, width } from "./draw"
import { t } from "./l10n"
import type { GuideItem } from "./onboarding"
import { fitGraphicText, font, popupFont, roundedBox, surfaceBox } from "./workspace-graphic"

export type GuideAction = "guideUse" | "guideNext" | "guideBack" | "guideClose" | { guideStep: number }

/** A clickable part of the card, in cells from the card's left edge. */
export type GuidePart = {
  action: GuideAction
  kind: "primary" | "button" | "close" | "step"
  row: number
  x: number
  cells: number
  label: string
  current?: boolean
}

export type GuideCard = {
  title: string
  hint?: { x: number; label: string }
  detail: string
  progress?: { x: number; label: string }
  parts: GuidePart[]
}

export type GuideColors = {
  background: string; surface: string; ink: string; muted: string
  accent: string; hover: string; border: string; glass?: string
}

/** Rows of the card: the step and its close button, why it helps, and the choices. */
export const GUIDE_ROWS = 3

const button = (label: string) => width(label) + 2

type Variant = { steps?: true; progress?: true; back: string; skip: string; primary: string }

/** Lay out the card in `cells` columns. Wide cards name every choice in
 * words and list the steps. Narrow cards drop the step list first, then the
 * key hints, then the words of Back and Skip; the main action keeps its words. */
export function guideLayout(item: GuideItem, cells: number, keys: boolean): GuideCard {
  const parts: GuidePart[] = []

  const closeWords = t("Close guide") + " ×"
  const fullClose = cells - 1 - button(closeWords)
  const close = width(item.title) <= fullClose - 3 ? closeWords : "×"
  const closeX = cells - 1 - button(close)
  parts.push({ action: "guideClose", kind: "close", row: 0, x: closeX, cells: button(close), label: close })
  const title = fit(item.title, closeX - 3)
  const hintText = item.key ? t("or type {0}", item.key) : ""
  const hintX = 2 + width(title) + 2
  const hint = hintText && hintX + width(hintText) <= closeX - 1 ? { x: hintX, label: hintText } : undefined

  const back = "← " + t("Back")
  const skip = item.last ? t("Finish") : t("Skip") + " →"
  const primary = t("Try it")
  const variants: Variant[] = [
    { steps: true, back, skip, primary: keys ? primary + " ↵" : primary },
    { progress: true, back, skip, primary: keys ? primary + " ↵" : primary },
    { back, skip, primary: keys ? primary + " ↵" : primary },
    { back, skip, primary },
    { back: "←", skip, primary },
    { back: "←", skip: item.last ? "✓" : "→", primary },
  ]
  const progressLabel = `${item.index + 1}/${item.count}`
  const fits = (v: Variant) => {
    const labels = [...(item.first ? [] : [v.back]), v.skip, v.primary]
    const buttons = labels.reduce((sum, label) => sum + button(label) + 1, 0)
    const lead = v.steps ? 1 + 3 * item.count + 2 : v.progress ? 2 + width(progressLabel) + 2 : 1
    return lead + buttons <= cells
  }
  const choice = variants.find(fits) ?? variants[variants.length - 1]!
  // The last resort shortens only the main action, after the arrows.
  const arrows = (item.first ? 0 : button(choice.back) + 1) + button(choice.skip) + 1
  const primaryLabel = fit(choice.primary, Math.max(1, cells - 2 - arrows - 2))
  const row = [
    ...(item.first ? [] : [{ action: "guideBack", kind: "button", label: choice.back } as const]),
    { action: item.last ? "guideClose" : "guideNext", kind: "button", label: choice.skip } as const,
    { action: "guideUse", kind: "primary", label: primaryLabel } as const,
  ]
  let right = cells - 1
  for (const part of row.reverse()) {
    right -= button(part.label)
    parts.push({ ...part, row: 2, x: right, cells: button(part.label) })
    right -= 1
  }
  if (choice.steps) {
    for (let i = 0; i < item.count; i++) {
      parts.push({ action: { guideStep: i }, kind: "step", row: 2, x: 1 + 3 * i, cells: 3, label: String(i + 1), current: i === item.index })
    }
  }
  return {
    title, hint, detail: fit(item.detail, cells - 4),
    progress: choice.progress ? { x: 2, label: progressLabel } : undefined, parts,
  }
}

/** The card on the 9 by 18 graphic grid, styled like the picker cards. */
export function paintGuide(ctx: SKRSContext2D, w: number, h: number, card: GuideCard, colors: GuideColors, hover: boolean[]): void {
  surfaceBox(ctx, 0, 0, w, h, 14, colors.surface, colors.glass)
  const closeX = card.parts.find(part => part.kind === "close")?.x ?? w / 9
  ctx.textAlign = "left"
  ctx.fillStyle = colors.ink
  ctx.font = popupFont("label", true)
  const title = fitGraphicText(ctx, card.title, closeX * 9 - 30)
  ctx.fillText(title, 18, 10)
  if (card.hint) {
    const start = 18 + ctx.measureText(title).width + 14
    ctx.font = popupFont("detail")
    ctx.fillStyle = colors.muted
    const room = closeX * 9 - 8 - start
    if (room > 24) ctx.fillText(fitGraphicText(ctx, card.hint.label, room), start, 10)
  }
  ctx.font = popupFont("detail")
  ctx.fillStyle = colors.muted
  ctx.fillText(fitGraphicText(ctx, card.detail, w - 36), 18, 26.5)
  if (card.progress) {
    ctx.font = font(13, 600)
    ctx.fillStyle = colors.accent
    ctx.fillText(card.progress.label, card.progress.x * 9, 42.5)
  }
  card.parts.forEach((part, i) => {
    const over = hover[i] ?? false
    const cy = part.row === 0 ? 10 : 42.5
    const left = part.x * 9 + 2
    const span = part.cells * 9 - 4
    ctx.textAlign = "center"
    if (part.kind === "step") {
      const cx = (part.x + 1.5) * 9
      ctx.beginPath()
      ctx.arc(cx, cy, 7.5, 0, Math.PI * 2)
      if (part.current) {
        ctx.fillStyle = colors.accent
        ctx.fill()
      } else {
        ctx.strokeStyle = over ? colors.accent : colors.muted
        ctx.lineWidth = 1.3
        ctx.stroke()
      }
      ctx.font = font(11, 700)
      ctx.fillStyle = part.current ? colors.background : over ? colors.accent : colors.muted
      ctx.fillText(part.label, cx, cy + 0.5)
      return
    }
    if (part.kind === "primary") {
      roundedBox(ctx, left, cy - 8, span, 16, 8, colors.accent)
      if (over) {
        ctx.strokeStyle = colors.ink
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.roundRect(left + 0.6, cy - 7.4, span - 1.2, 14.8, 7.4)
        ctx.stroke()
      }
      ctx.font = font(13, 650)
      ctx.fillStyle = colors.background
    } else if (part.kind === "button") {
      if (over) roundedBox(ctx, left, cy - 8, span, 16, 8, colors.hover)
      else {
        ctx.strokeStyle = colors.border
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.roundRect(left + 0.5, cy - 7.5, span - 1, 15, 7.5)
        ctx.stroke()
      }
      ctx.font = font(13, 500)
      ctx.fillStyle = over ? colors.accent : colors.ink
    } else {
      if (over) roundedBox(ctx, left, cy - 8, span, 16, 8, colors.hover)
      ctx.font = font(13, 500)
      ctx.fillStyle = over ? colors.accent : colors.muted
    }
    ctx.fillText(fitGraphicText(ctx, part.label, span - 8), left + span / 2, cy + 0.5)
  })
}
