import type { Renderable } from "@opentui/core"
import type { SKRSContext2D } from "@napi-rs/canvas"
import { chars, width } from "./draw"
import type { LineInput } from "./line-input"
import { accountLogo, drawAccountRow } from "./account-picker"
import { drawProjectIcon } from "./project-icons"
import { drawPaletteRow } from "./palette-row"
import { t } from "./l10n"
import type { PickerModel } from "./picker"
import { currentTheme, theme } from "./theme"
import { usageGlyphs, usageInk, usageLogo } from "./usage-icons"
import { fitGraphicText, font, popupFont, roundedBox, surfaceBox, type WorkspaceGraphic } from "./workspace-graphic"
import { drawThemeSwatch } from "./theme-swatch"
import { settingsIcon } from "./workspace-settings-icons"

export const agentGlyphs = {
  claude: usageGlyphs.claude[0]!, codex: usageGlyphs.openai[0]!, custom: " ⚇", accounts: "👥", terminal: ">_",
  antigravity: usageGlyphs.antigravity[0]!, opencode: usageGlyphs.opencode[0]!,
}

type Query = ReturnType<LineInput["view"]>
type CardLayout = {
  first: number; step: number; visible: number; scrollTop: number; hover: number
  query?: Query; native: boolean; caret: (column: number) => void
}

/** Keep the insertion point visible even when wide text overflows the header.
 * LineInput measures cells. The card uses the actual proportional font. */
function queryHeader(
  ctx: SKRSContext2D, query: Query, cy: number, room: number,
  colors: { ink: string; accent: string; selected: string; selectedInk: string },
): number {
  const length = width(query.text)
  const pixels = (cells: number) => {
    if (cells === 0) return 0
    if (cells === length) return ctx.measureText(query.text).width
    let offset = 0
    let prefix = ""
    for (const part of chars(query.text)) {
      if (offset >= cells) break
      prefix += part
      offset += width(part)
    }
    return ctx.measureText(prefix).width
  }
  const cursor = pixels(query.cursor)
  const origin = 66 - Math.max(0, cursor - room + 3)
  const caret = origin + cursor
  ctx.save()
  ctx.beginPath()
  ctx.rect(64, cy - 18, room + 2, 36)
  ctx.clip()
  ctx.fillStyle = colors.ink
  ctx.fillText(query.text, origin, cy)
  if (query.selection) {
    const left = origin + pixels(query.selection.start)
    const span = origin + pixels(query.selection.end) - left
    ctx.save()
    roundedBox(ctx, left, cy - 14, span, 28, 3, colors.selected)
    ctx.clip()
    ctx.fillStyle = colors.selectedInk
    ctx.fillText(query.text, origin, cy)
    ctx.restore()
  }
  roundedBox(ctx, caret - 1, cy - 12, 2, 24, 1, colors.accent)
  ctx.restore()
  return Math.floor(caret / 9)
}

/** A prompt in a window: the mark of a terminal pane next to agent logos. */
export function terminalMark(ctx: SKRSContext2D, x: number, y: number, ink: string, size = 26): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / 26, size / 26)
  ctx.translate(-x, -y)
  ctx.strokeStyle = ink
  ctx.lineWidth = 2.2
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.beginPath()
  ctx.roundRect(x - 13, y - 10, 26, 20, 4)
  ctx.moveTo(x - 7, y - 4)
  ctx.lineTo(x - 2, y)
  ctx.lineTo(x - 7, y + 4)
  ctx.moveTo(x + 1, y + 5)
  ctx.lineTo(x + 7, y + 5)
  ctx.stroke()
  ctx.restore()
}

export function drawPickerCard(graphic: WorkspaceGraphic, view: Renderable, model: PickerModel, layout: CardLayout): boolean {
  const p = currentTheme().workspace
  const colors = {
    outside: p["chat.background"] ?? theme.bg,
    border: p.border ?? theme.border,
    glass: p.glass,
    base: p["composer.background"] ?? theme.widget,
    ink: p["composer.foreground"] ?? theme.bright,
    muted: p["composer.placeholder"] ?? theme.dim,
    selected: p["chat.userBackground"] ?? theme.treeSelectedFocused,
    selectedInk: p["chat.userForeground"] ?? theme.listSelectionFg,
    hover: p["sidebar.hoverBackground"] ?? theme.treeSelected,
    accent: p.accent ?? theme.accent,
    light: currentTheme().type === "light",
  }
  const { first, step, visible, scrollTop, hover } = layout
  const items = model.items.slice(scrollTop, scrollTop + visible)
  const offset = layout.native ? first - 1 : 0
  const title = model.mode === "commands" ? t("Commands") : model.placeholder()
  const empty = !items.length && model.query() ? t("No results") : ""
  const key = JSON.stringify([title, empty, items, model.items.length, model.selected, layout, colors])
  return graphic.draw(view.x, view.y + offset, view.width, view.height - offset, key, (ctx, w, h) => {
    ctx.fillStyle = offset ? colors.base : colors.outside
    ctx.fillRect(0, 0, w, h)
    const edge = offset ? -18 : 0
    roundedBox(ctx, 0, edge, w, h - edge, 18, colors.border)
    surfaceBox(ctx, 1, 1 + edge, w - 2, h - 2 - edge, 17, colors.base, colors.glass)

    const top = (first - offset) * 18
    const row = step * 18
    if (!offset && (title || layout.query)) {
      const account = items[0]?.account
      if (account?.kind === "action") accountLogo(ctx, account, 36, top / 2, colors.ink, colors.base)
      else {
        ctx.strokeStyle = colors.muted
        ctx.lineWidth = 2.2
        ctx.lineCap = "round"
        ctx.beginPath()
        ctx.arc(35, top / 2 - 1, 8, 0, Math.PI * 2)
        ctx.moveTo(41, top / 2 + 5)
        ctx.lineTo(47, top / 2 + 11)
        ctx.stroke()
      }
      ctx.fillStyle = colors.ink
      ctx.font = popupFont("title")
      if (layout.query) layout.caret(queryHeader(ctx, layout.query, top / 2, w - 94, colors))
      else ctx.fillText(fitGraphicText(ctx, title, w - 94), 66, top / 2)
    }
    if (empty) {
      ctx.fillStyle = colors.muted
      ctx.font = popupFont("label")
      ctx.fillText(fitGraphicText(ctx, empty, w - 94), 66, top + row / 2)
    }
    if (items.length < model.items.length) {
      const track = items.length * row
      const thumb = Math.max(18, track * items.length / model.items.length)
      const progress = scrollTop / (model.items.length - items.length)
      roundedBox(ctx, w - 6, top + progress * (track - thumb), 3, thumb, 1.5, colors.muted)
    }

    items.forEach((item, index) => {
      const selected = scrollTop + index === model.selected
      const focused = selected || index === hover
      const y = top + (index + 0.5) * row
      const ink = selected ? colors.selectedInk : colors.ink
      const bg = selected ? colors.selected : focused ? colors.hover : colors.base
      if (model.gridColumns && index >= 2 && item.projectMark) {
        const cell = (w - 18) / model.gridColumns
        const cx = 9 + ((index - 2) % model.gridColumns + 0.5) * cell
        const cy = top + (2.5 + Math.floor((index - 2) / model.gridColumns)) * row
        const size = Math.min(cell - 12, row - 12, 38)
        if (focused) surfaceBox(ctx, cx - cell / 2 + 1, cy - row / 2 + 1, cell - 2, row - 2, 11, bg, colors.glass)
        if (item.keys) {
          roundedBox(ctx, cx - size / 2 - 4, cy - size / 2 - 4, size + 8, size + 8, 11, colors.accent)
          roundedBox(ctx, cx - size / 2 - 2, cy - size / 2 - 2, size + 4, size + 4, 9, bg)
        }
        drawProjectIcon(ctx, item.projectMark.icon, item.projectMark.color, cx, cy, size)
        return
      }
      if (focused) surfaceBox(ctx, 9, y - row / 2 + 1, w - 18, row - 2, 11, bg, colors.glass)
      if (item.swatch) {
        const size = Math.min(180, Math.max(120, w * 0.32))
        drawThemeSwatch(ctx, item.swatch, w - size - 24, y - 18, size, 36)
        ctx.font = popupFont("label", selected)
        ctx.fillStyle = ink
        ctx.textAlign = "left"
        ctx.fillText(fitGraphicText(ctx, item.label, w - size - 64), 26, y)
        return
      }
      if (item.account) {
        drawAccountRow(ctx, item.account, item, w, y, { ink, bg, selected, muted: selected ? ink : colors.muted, accent: colors.accent })
        return
      }
      if (item.fontPreview) {
        // Keep names readable even for symbol fonts. Draw only the specimen in the proposed face.
        const specimen = w >= 400 ? "Aa 한글 123" : "Aa 한글"
        const sampleWidth = w >= 400 ? 148 : 100
        const labelWidth = w - sampleWidth - 72
        ctx.textAlign = "left"
        ctx.font = popupFont("label", selected)
        ctx.fillStyle = ink
        ctx.fillText(fitGraphicText(ctx, item.label, labelWidth), 26, y)
        ctx.textAlign = "right"
        ctx.font = font(18, 500, item.fontPreview)
        ctx.fillStyle = focused ? ink : colors.muted
        ctx.fillText(specimen, w - 26, y, sampleWidth)
        return
      }
      if (!item.agentIcon) {
        drawPaletteRow(ctx, item, w, y, selected, ink, selected ? ink : colors.muted, colors.accent)
        return
      }
      switch (item.agentIcon) {
        case "claude": case "antigravity": case "opencode":
          usageLogo(ctx, item.agentIcon, 36, y, usageInk(item.agentIcon, ink, colors.light))
          break
        case "codex": usageLogo(ctx, "openai", 36, y, ink); break
        case "custom": settingsIcon(ctx, "provider", 36, y, ink); break
        case "terminal": terminalMark(ctx, 36, y, ink); break
        case "accounts":
          settingsIcon(ctx, "accounts", 36, y, ink)
          settingsIcon(ctx, "next", w - 32, y, focused ? ink : colors.muted)
          break
      }
      let end = w - 54
      if (item.detail) {
        const active = item.detail === t("Active")
        ctx.font = popupFont("detail", active)
        ctx.textAlign = "right"
        ctx.fillStyle = active ? colors.accent : selected ? ink : colors.muted
        ctx.fillText(item.detail, w - 28, y, 96)
        end -= Math.min(ctx.measureText(item.detail).width, 96)
        if (active) roundedBox(ctx, end + 8, y - 4, 8, 8, 4, colors.accent)
      }
      ctx.textAlign = "left"
      ctx.fillStyle = ink
      ctx.font = popupFont("label", selected)
      ctx.fillText(fitGraphicText(ctx, item.label, end - 66), 66, y)
    })
  })
}
