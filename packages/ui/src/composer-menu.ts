import type { SKRSContext2D } from "@napi-rs/canvas"
import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { Chat } from "./agent-workspace"
import { clean } from "./agents-view"
import { contextDetails, drawContextRing } from "./context-gauge"
import { fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { PickerItem } from "./picker"
import { color, currentTheme, theme } from "./theme"
import { fitGraphicText, popupFont, roundedBox, menuSurface, WorkspaceGraphic } from "./workspace-graphic"
import { workspaceSymbol } from "./workspace-symbols"

type Anchor = { x: number; y: number; width: number }
type Row = { label: string; detail: string; icon: string }
const line = (value: string) => clean(value).replace(/\s+/gu, " ").trim()

function iconFor(label: string): string {
  switch (label) {
    case t("Choose File"):
    case t("Include Active File"): return "▤"
    case t("Choose Image"): return "▧"
    case t("Image Path"):
    case t("File Path"): return "↗"
    case t("Paste Image"): return "▣"
    case t("Restored Messages"): return "◷"
    case t("Preview Context"): return "⌕"
    case t("Default"): return "☷"
    case t("Ask for Approval"): return "?"
    case t("Approve for Me"): return "✓"
    case t("Full Access"): return "◇"
    default: {
      const [start = "", end = ""] = t("Remove {0}", "\0").split("\0")
      return label.startsWith(start) && label.endsWith(end) ? "−" : "›"
    }
  }
}

function drawIcon(ctx: SKRSContext2D, icon: string, x: number, y: number, ink: string): void {
  if (icon === "✓") return workspaceSymbol(ctx, "approval", x, y, ink)
  if (icon === "◷") return workspaceSymbol(ctx, "chats", x, y, ink)
  ctx.save()
  ctx.translate(x, y)
  ctx.lineCap = ctx.lineJoin = "round"
  ctx.lineWidth = 1.8
  ctx.strokeStyle = ctx.fillStyle = ink
  ctx.beginPath()
  switch (icon) {
    case "▤":
      ctx.roundRect(-7, -10, 14, 20, 2)
      for (const dy of [-4, 0, 4]) {
        ctx.moveTo(-3, dy)
        ctx.lineTo(3, dy)
      }
      break
    case "▧":
      ctx.roundRect(-10, -8, 20, 16, 3)
      ctx.moveTo(-9, 5)
      ctx.lineTo(-4, 0)
      ctx.lineTo(0, 4)
      ctx.lineTo(5, -1)
      ctx.lineTo(10, 4)
      ctx.moveTo(4, -3.5)
      ctx.arc(2.5, -3.5, 1.5, 0, Math.PI * 2)
      break
    case "↗":
      ctx.moveTo(-7, 7)
      ctx.lineTo(7, -7)
      ctx.lineTo(-3, -7)
      ctx.moveTo(7, -7)
      ctx.lineTo(7, 3)
      break
    case "▣":
      ctx.roundRect(-8, -8, 16, 18, 3)
      ctx.roundRect(-4, -10, 8, 5, 2)
      ctx.moveTo(-3, 2)
      ctx.lineTo(3, 2)
      ctx.moveTo(0, -1)
      ctx.lineTo(0, 5)
      break
    case "⌕":
      ctx.arc(-2, -2, 7, 0, Math.PI * 2)
      ctx.moveTo(3, 3)
      ctx.lineTo(9, 9)
      break
    case "☷":
      for (const dy of [-7, 0, 7]) {
        const cx = dy === 0 ? 4 : -4
        ctx.moveTo(-10, dy)
        ctx.lineTo(cx - 2.5, dy)
        ctx.moveTo(cx + 2.5, dy)
        ctx.arc(cx, dy, 2.5, 0, Math.PI * 2)
        ctx.lineTo(10, dy)
      }
      break
    case "?":
      ctx.moveTo(0, -10)
      ctx.lineTo(9, -6)
      ctx.quadraticCurveTo(9, 6, 0, 10)
      ctx.quadraticCurveTo(-9, 6, -9, -6)
      ctx.closePath()
      ctx.moveTo(-2, -3)
      ctx.bezierCurveTo(-2, -7, 5, -5, 2, -1)
      ctx.lineTo(0, 1)
      ctx.moveTo(0, 4)
      ctx.lineTo(0, 4.1)
      break
    case "◇":
      ctx.roundRect(-8, -1, 16, 11, 3)
      ctx.moveTo(-5, -1)
      ctx.lineTo(-5, -5)
      ctx.arc(0, -5, 5, Math.PI, Math.PI * 2)
      ctx.moveTo(0, 3)
      ctx.lineTo(0, 6)
      break
    case "›":
      ctx.moveTo(-3, -6)
      ctx.lineTo(3, 0)
      ctx.lineTo(-3, 6)
      break
    default:
      ctx.arc(0, 0, 9, 0, Math.PI * 2)
      ctx.moveTo(-4, 0)
      ctx.lineTo(4, 0)
  }
  ctx.stroke()
  ctx.restore()
}

/** A short action list anchored to the composer. The surrounding backdrop handles outside clicks. */
export class ComposerMenu extends Renderable {
  private readonly graphic: WorkspaceGraphic
  private title = ""
  private context?: { chat: Pick<Chat, "contextUsage">; modelWindow?: number }
  private rows: Row[] = []
  private accept?: (index: number) => Promise<void>
  private selected = 0
  private first = 0
  private capacity = 1
  private step = 2
  private heading = 2
  private preferredWidth = 30

  constructor(ctx: RenderContext, images: boolean, private readonly choose: (run: () => Promise<void>) => void,
    private readonly cancel: () => void) {
    super(ctx, { position: "absolute", left: 0, top: 0, width: 30, height: 4, zIndex: 22, visible: false })
    this.graphic = new WorkspaceGraphic(ctx, this, images)
    const hit = (y: number) => {
      const row = Math.floor((y - this.y - this.heading) / this.step)
      return row >= 0 && row < this.capacity ? this.first + row : -1
    }
    this.onMouseDown = e => {
      e.stopPropagation()
      if (e.button === 0) this.activate(hit(e.y))
    }
    this.onMouseUp = e => e.stopPropagation()
    this.onMouseMove = e => {
      e.stopPropagation()
      const index = hit(e.y)
      if (index >= 0 && index !== this.selected) this.select(index)
    }
    this.onMouseScroll = e => {
      e.stopPropagation()
      if (!this.rows.length) return
      const direction = e.scroll?.direction
      if (direction !== "down" && direction !== "up") return
      this.first = Math.max(0, Math.min(this.rows.length - this.capacity, this.first + (direction === "down" ? 1 : -1)))
      this.select(Math.min(this.first + this.capacity - 1, Math.max(this.first, this.selected)))
    }
  }

  openContext(chat: Pick<Chat, "contextUsage">, modelWindow?: number): void {
    this.close()
    this.context = { chat, modelWindow }
    this.title = t("Context")
    this.preferredWidth = 42
    this.visible = true
    this.requestRender()
  }

  open(title: string, items: PickerItem[], accept: (index: number) => Promise<void>): void {
    if (!items.length) {
      this.close()
      return this.cancel()
    }
    this.title = line(title)
    this.context = undefined
    this.rows = items.map(item => ({ label: line(item.label), detail: line(item.detail ?? ""), icon: this.title ? iconFor(item.label) : "" }))
    this.accept = accept
    this.first = 0
    this.selected = Math.max(0, this.rows.findIndex(row => row.detail === "✓"))
    this.preferredWidth = Math.max(30, Math.min(46, width(this.title) + 7))
    for (const row of this.rows) {
      const cells = width(row.label) + width(row.detail) + 10
      this.preferredWidth = Math.max(this.preferredWidth, Math.min(46, cells))
    }
    this.visible = true
    this.requestRender()
  }

  place(anchor: Anchor, screenWidth: number, screenHeight: number) {
    // Completions use the composer as their search field. Keep the card still as the query changes.
    const suggestions = !this.title
    const preferred = suggestions ? Math.min(40, anchor.width) : this.preferredWidth
    const width = Math.max(1, Math.min(preferred, screenWidth))
    const above = Math.max(0, Math.min(screenHeight, anchor.y))
    const below = Math.max(0, screenHeight - above - 1)
    const up = suggestions ? above > 0 : above >= 6 || above >= below
    const room = Math.max(1, up ? above : below)
    this.step = room >= (this.context ? 3 : 6) && width >= 24 ? 2 : 1
    if (this.context) {
      this.heading = Math.min(this.step + 1, room)
      this.capacity = 0
    } else {
      this.heading = !suggestions && room > this.step ? this.step : 0
      this.capacity = Math.max(1, Math.min(suggestions ? 5 : 8, this.rows.length, Math.floor((room - this.heading) / this.step)))
    }
    const height = this.heading + this.capacity * this.step
    const align = anchor.x + width <= screenWidth ? anchor.x : anchor.x + anchor.width - width
    const left = Math.max(0, Math.min(screenWidth - width, align))
    const top = Math.max(0, Math.min(screenHeight - height, up ? above - height : above + 1))
    this.left = left
    this.top = top
    this.width = width
    this.height = height
    this.reveal()
    return { left, top, width, height }
  }

  key(k: KeyInput): void {
    if (!this.visible) return
    if (this.context) {
      if (k.name === "escape" || k.name === "return" || k.name === "enter") {
        this.close()
        this.cancel()
      }
      return
    }
    switch (k.name) {
      case "escape":
        this.close()
        return this.cancel()
      case "return":
      case "enter": return this.activate(this.selected)
      case "up": return this.select((this.selected + this.rows.length - 1) % this.rows.length)
      case "down": return this.select((this.selected + 1) % this.rows.length)
      case "home": return this.select(0)
      case "end": return this.select(this.rows.length - 1)
      case "pageup": return this.select(Math.max(0, this.selected - this.capacity))
      case "pagedown": return this.select(Math.min(this.rows.length - 1, this.selected + this.capacity))
    }
  }

  close(): void {
    this.visible = false
    this.graphic.hide()
    this.accept = undefined
    this.context = undefined
    this.rows = []
  }

  private activate(index: number): void {
    const accept = this.accept
    if (!this.visible || !accept || !this.rows[index]) return
    this.close()
    this.choose(() => accept(index))
  }

  private select(index: number): void {
    this.selected = index
    this.reveal()
    this.requestRender()
  }

  private reveal(): void {
    const first = Math.max(this.selected - this.capacity + 1, Math.min(this.selected, this.first))
    this.first = Math.max(0, Math.min(this.rows.length - this.capacity, first))
  }

  protected override destroySelf(): void {
    this.graphic.dispose()
    super.destroySelf()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const p = currentTheme().workspace
    const bg = p["sidebar.background"] ?? theme.panel
    const border = p.border ?? theme.border
    const fg = p["chat.foreground"] ?? theme.bright
    const muted = p["header.branch"] ?? theme.dim
    const accent = p.accent ?? theme.accent
    const active = p["chat.userBackground"] ?? theme.treeSelected
    const activeText = p["chat.userForeground"] ?? fg
    const visible = this.rows.slice(this.first, this.first + this.capacity)
    const pad = this.width > 8 ? 1 : 0
    const start = this.title && this.width >= 15 ? 5 : pad
    fill(buf, this.x, this.y, this.width, this.height, color(bg))
    const usage = this.context ? contextDetails(this.context.chat.contextUsage, this.context.modelWindow) : undefined
    if (usage) {
      const room = this.width - pad * 2
      const tail = width(usage.percent)
      const label = this.heading === 1 ? usage.tokens : usage.label
      text(buf, this.x + pad, this.y, label, room - tail, color(fg), color(bg), true)
      if (tail && tail <= room) text(buf, this.x + pad + room - tail, this.y, usage.percent, tail, color(accent), color(bg), true)
      if (this.heading > 1) text(buf, this.x + pad, this.y + 1, usage.tokens, room, color(muted), color(bg))
    } else if (this.heading) text(buf, this.x + pad, this.y, this.title, this.width - pad * 2, color(muted), color(bg), true)
    visible.forEach((row, i) => {
      const y = this.y + this.heading + i * this.step
      const selected = this.first + i === this.selected
      const back = color(selected ? active : bg)
      if (selected) fill(buf, this.x, y, this.width, this.step, back)
      const room = this.width - start - pad
      const tail = row.detail ? Math.min(Math.floor(room / 2), width(row.detail) + 1) : 0
      if (start === 5) text(buf, this.x + 2, y, row.icon, 2, color(selected ? accent : muted), back)
      text(buf, this.x + start, y, row.label, room - tail, color(selected ? (this.title ? activeText : accent) : fg), back, selected)
      if (tail > 1) text(buf, this.x + this.width - tail - pad + 1, y, row.detail, tail - 1, color(row.detail === "✓" ? accent : muted), back)
    })
    if (this.step !== 2 || !this.graphic.supported) {
      this.graphic.hide()
      return
    }
    const outside = p["chat.background"] ?? theme.bg
    const key = JSON.stringify([this.title, usage, this.selected, this.first, this.rows.length, visible, bg, border, fg, muted, active, activeText, accent, p.glass])
    this.graphic.draw(this.x, this.y, this.width, this.height, key, (ctx, w, h) => {
      menuSurface(ctx, w, h, bg, border, p.glass)
      if (usage) {
        const ink = usage.ratio === undefined ? muted : usage.ratio >= 1 ? theme.error : accent
        drawContextRing(ctx, 28, 28, 12, ink, usage.ratio)
        ctx.font = popupFont("label", true)
        const tail = ctx.measureText(usage.percent).width
        ctx.fillStyle = fg
        ctx.fillText(usage.label, 52, 18, w - 82 - tail)
        ctx.fillStyle = ink
        if (tail) ctx.fillText(usage.percent, w - 20 - tail, 18)
        ctx.font = popupFont("detail")
        ctx.fillStyle = muted
        ctx.fillText(usage.tokens, 52, 38, w - 72)
      } else if (this.heading) {
        ctx.font = popupFont("detail", true)
        ctx.fillStyle = muted
        ctx.fillText(fitGraphicText(ctx, this.title, w - 36), 18, 19)
      }
      visible.forEach((row, i) => {
        const y = (this.heading + i * this.step + 1) * 18 - (this.heading ? 3 : 0)
        const selected = this.first + i === this.selected
        const half = this.heading ? 14 : 12
        if (selected) roundedBox(ctx, 8, y - half, w - 16, half * 2, 9, active)
        if (row.icon) drawIcon(ctx, row.icon, 27, y, selected ? accent : muted)
        const left = row.icon ? 46 : 18
        let room = w - left - 20
        if (row.detail) {
          ctx.font = popupFont("detail", row.detail === "✓")
          const value = fitGraphicText(ctx, row.detail, room * 0.48)
          const size = ctx.measureText(value).width
          ctx.fillStyle = row.detail === "✓" ? accent : muted
          ctx.fillText(value, w - 20 - size, y)
          room -= size + 12
        }
        ctx.font = popupFont("label", selected)
        ctx.fillStyle = selected ? (this.title ? activeText : accent) : fg
        ctx.fillText(fitGraphicText(ctx, row.label, room), left, y)
      })
      if (this.rows.length > this.capacity) {
        const start = this.heading * 18 || 10
        const track = h - start - 10
        const thumb = Math.max(12, track * this.capacity / this.rows.length)
        const offset = this.first * (track - thumb) / (this.rows.length - this.capacity)
        roundedBox(ctx, w - 7, start + offset, 2, thumb, 1, muted)
      }
    }, outside)
  }
}
