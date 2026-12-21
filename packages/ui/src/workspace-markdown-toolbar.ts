import type { SKRSContext2D } from "@napi-rs/canvas"
import type { OptimizedBuffer, Renderable, RenderContext } from "@opentui/core"
import { basename } from "node:path"
import { fill, fit, text, width } from "./draw"
import { t } from "./l10n"
import { color, currentTheme, theme } from "./theme"
import { fitGraphicText, popupFont, surfaceBox, WorkspaceGraphic } from "./workspace-graphic"

export type DocumentAction = "copyImage" | "source" | "edit" | "preview" | "chat" | "split" | "outline" | "save" | "close" | "cancel" | "discard"
type Button = { from: number; to: number; action: DocumentAction; label: string; selected: boolean }
const symbols = { copyImage: "⧉", source: "<>", edit: "✎", preview: "◉", chat: "◧", split: "◫", outline: "☰", save: "↓", close: "×", cancel: "↶", discard: "×" }

function icon(ctx: SKRSContext2D, action: DocumentAction, x: number, y: number, ink: string): void {
  ctx.save()
  ctx.translate(x - 10, y - 10)
  ctx.strokeStyle = ink
  ctx.lineWidth = 1.8
  ctx.lineJoin = ctx.lineCap = "round"
  ctx.beginPath()
  const line = (x: number, y: number, u: number, v: number) => {
    ctx.moveTo(x, y)
    ctx.lineTo(u, v)
  }
  switch (action) {
    case "copyImage":
      ctx.roundRect(7, 7, 12, 12, 2)
      line(4, 13, 3, 13)
      ctx.quadraticCurveTo(1, 13, 1, 11)
      ctx.lineTo(1, 3)
      ctx.quadraticCurveTo(1, 1, 3, 1)
      ctx.lineTo(11, 1)
      ctx.quadraticCurveTo(13, 1, 13, 3)
      ctx.lineTo(13, 4)
      break
    case "chat":
      ctx.roundRect(1, 2, 18, 16, 3)
      line(10, 2, 10, 18)
      ctx.fillStyle = ink
      ctx.fillRect(3, 5, 5, 10)
      break
    case "split":
      ctx.roundRect(1, 3, 18, 14, 2.5)
      line(10, 3, 10, 17)
      break
    case "outline":
      for (const row of [4, 10, 16]) {
        line(2, row, 3, row)
        line(7, row, 18, row)
      }
      break
    case "source":
      line(6, 5, 1, 10)
      ctx.lineTo(6, 15)
      line(14, 5, 19, 10)
      ctx.lineTo(14, 15)
      line(12, 2, 8, 18)
      break
    case "preview":
      ctx.moveTo(1, 10)
      ctx.bezierCurveTo(6, 1, 14, 1, 19, 10)
      ctx.bezierCurveTo(14, 19, 6, 19, 1, 10)
      ctx.moveTo(13, 10)
      ctx.arc(10, 10, 3, 0, 2 * Math.PI)
      break
    case "edit":
      line(2, 18, 3, 13)
      ctx.lineTo(14, 2)
      ctx.lineTo(18, 6)
      ctx.lineTo(7, 17)
      ctx.closePath()
      line(11, 5, 15, 9)
      break
    case "save":
      line(10, 2, 10, 13)
      line(5, 8, 10, 13)
      ctx.lineTo(15, 8)
      line(2, 13, 2, 17)
      ctx.lineTo(18, 17)
      ctx.lineTo(18, 13)
      break
    case "cancel":
      line(8, 3, 2, 9)
      ctx.lineTo(8, 15)
      ctx.moveTo(2, 9)
      ctx.lineTo(12, 9)
      ctx.quadraticCurveTo(18, 9, 18, 16)
      break
    default:
      line(4, 4, 16, 16)
      line(4, 16, 16, 4)
  }
  ctx.stroke()
  ctx.restore()
}

export class DocumentToolbar {
  private readonly graphic: WorkspaceGraphic
  private buttons: Button[] = []
  private hover?: DocumentAction

  constructor(ctx: RenderContext, private view: Renderable, images: boolean) {
    this.graphic = new WorkspaceGraphic(ctx, view, images)
  }

  dispose(): void { this.graphic.dispose() }

  hit(x: number, y: number): DocumentAction | undefined {
    if (y < this.view.y || y >= this.view.y + 3) return
    const col = x - this.view.x
    return this.buttons.find(b => col >= b.from && col < b.to)?.action
  }

  highlight(action?: DocumentAction): void {
    if (this.hover === action) return
    this.hover = action
    this.view.requestRender()
  }

  /** `detail` follows the file name, dimmer: the checklist progress. */
  draw(buf: OptimizedBuffer, actions: DocumentAction[], file: string, dirty: boolean, selected: number, note: string, detail = ""): void {
    const labels = {
      source: t("Show Source"), edit: t("Edit"), preview: t("Open Preview"), chat: t("Chat"), split: t("Side by Side"), outline: t("Outline"), save: t("Save"),
      copyImage: t("Copy Image"), close: "", cancel: t("Cancel"), discard: t("Don't Save"),
    }
    const { x, y, width: cols, height } = this.view
    const rows = Math.min(3, height)
    const p = currentTheme().workspace
    const fg = p["header.foreground"] ?? theme.fg
    const dim = p["chat.context"] ?? theme.dim
    const bg = p["header.background"] ?? theme.panel
    const accent = p.accent ?? theme.accent
    const base = p["composer.background"] ?? theme.input
    const hover = p["sidebar.hoverBackground"] ?? theme.treeSelected
    const active = p["chat.userBackground"] ?? theme.treeSelectedFocused
    const activeInk = p["chat.userForeground"] ?? theme.listSelectionFg
    let edge = cols
    this.buttons = []
    const compact = cols < 12 + actions.reduce((n, a) => n + width(labels[a]) + 6, 0)
    const span = compact ? Math.floor(cols / actions.length) : cols
    for (let i = actions.length - 1; i >= 0; i--) {
      const action = actions[i]!
      const label = compact && !actions.includes("cancel") ? "" : labels[action]
      const cells = Math.min(span, label ? width(label) + 6 : 5)
      this.buttons.push({ action, label, from: edge - cells, to: edge, selected: i === selected || (selected < 0 && dirty && action === "save") })
      edge -= cells
    }
    const name = width(file) > edge - 5 ? basename(file) : file
    const title = (dirty ? "●  " : "") + name
    const colors = (b: Button) => {
      if (b.selected) return { ink: activeInk, surface: active }
      return { ink: this.hover === b.action ? accent : fg, surface: this.hover === b.action ? hover : base }
    }
    fill(buf, x, y, cols, rows, color(bg))
    const key = JSON.stringify([title, detail, this.buttons, this.hover, fg, dim, accent, base, hover, p.glass, activeInk, active])
    if (rows < 3 || cols < 20 || !this.graphic.draw(x, y, cols, note ? 2 : 3, key, (ctx, _, h) => {
      if (edge >= 5) {
        ctx.font = popupFont("label", true)
        ctx.fillStyle = fg
        const shown = fitGraphicText(ctx, title, edge * 9 - 24)
        ctx.fillText(shown, 16, h / 2)
        const after = 16 + ctx.measureText(shown).width + 18
        if (detail && shown === title && after + 40 < edge * 9 - 8) {
          ctx.font = popupFont("label", false)
          ctx.fillStyle = dim
          ctx.fillText(fitGraphicText(ctx, detail, edge * 9 - 8 - after), after, h / 2)
        }
      }
      for (const b of this.buttons) {
        const { ink, surface } = colors(b)
        const left = b.from * 9 + 2
        const w = (b.to - b.from) * 9 - 6
        surfaceBox(ctx, left, h / 2 - 16, w, 32, 11, surface, p.glass)
        const label = w >= 50 ? b.label : ""
        ctx.font = popupFont("label", b.selected)
        const labelWidth = label ? Math.min(w - 38, ctx.measureText(label).width) : 0
        const center = left + (w - labelWidth) / 2
        icon(ctx, b.action, center - (label ? 4 : 0), h / 2, ink)
        if (label) {
          ctx.fillStyle = ink
          ctx.fillText(label, center + 13, h / 2, labelWidth)
        }
      }
    }, bg)) {
      this.graphic.hide()
      const row = y + Math.min(1, rows - 1)
      const used = text(buf, x + 2, row, title, edge - 3, color(fg), color(bg), true)
      if (detail && used === width(title) && width(title) + 3 + width(detail) <= edge - 3) text(buf, x + 4 + used, row, detail, edge, color(dim), color(bg))
      for (const b of this.buttons) {
        const { ink, surface } = colors(b)
        const n = b.to - b.from
        const label = fit(symbols[b.action] + (b.label ? " " + b.label : ""), n - 1)
        fill(buf, x + b.from, row, n - 1, 1, color(surface))
        text(buf, x + b.from + Math.floor((n - width(label)) / 2), row, label, n, color(ink), color(surface), true)
      }
    }
    if (note && rows >= 3) text(buf, x + 2, y + 2, note, cols - 3, color(fg), color(bg))
  }
}
