import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { accountInitial } from "./account-badge"
import { accountGlyph, accountLogo } from "./account-picker"
import { providerName } from "./accounts-ui"
import { accentColor } from "./chat-appearance"
import { fill, fit, outline, text, width } from "./draw"
import { t } from "./l10n"
import type { ModelUsage } from "./model-usage"
import { color, currentTheme, theme } from "./theme"
import { usageIcon, usageInk } from "./usage-icons"
import { font, WorkspaceGraphic } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

type DetailAction = "close" | "accounts" | "refresh"

/** Open just above the clicked usage strip, leaving the composer and drafts intact. */
export class UsageDetails extends Renderable {
  provider = ""
  accent = "coral"
  private account = { label: "", id: "" }
  private readonly header: WorkspaceGraphic
  private headerRows = 1
  private items: ModelUsage[] = []
  private first = 0
  private count = 1
  private inset = 0

  constructor(ctx: RenderContext, action: (value: DetailAction) => void, images = false) {
    super(ctx, { position: "absolute", width: 48, height: 7, right: 1, bottom: 1, zIndex: 18, visible: false })
    this.header = new WorkspaceGraphic(ctx, this, images)
    this.onMouseDown = e => {
      if (e.button !== 0) return
      const top = this.y + this.inset
      if (e.y >= top && e.y < top + this.headerRows) return action(e.x >= this.x + this.width - 4 ? "close" : "accounts")
      if (e.y === this.y + this.height - 1 - this.inset) action(e.x >= this.x + this.width - 5 ? "refresh" : "accounts")
    }
    this.onMouseScroll = e => {
      if (e.scroll?.direction === "up" || e.scroll?.direction === "down") this.scroll(e.scroll.direction === "up" ? -1 : 1)
    }
  }

  show(name: string, account: string, accountId: string | undefined, items: ModelUsage[]): void {
    this.provider = providerName(name)
    this.account = { label: account, id: accountId ?? "" }
    this.items = items.filter(row => providerName(row.name) === this.provider && row.accountId === accountId)
    this.first = 0
    this.visible = !!this.items.length
    if (!this.visible) this.header.hide()
    this.requestRender()
  }

  scroll(step: number): void {
    this.first = Math.max(0, Math.min(this.first + step, this.items.length - this.count))
    this.requestRender()
  }

  place(columns: number, rows: number, bottom: number) {
    this.count = Math.min(this.items.length, Math.max(1, Math.min(4, Math.floor((rows - bottom - 4) / 4))))
    const width = Math.max(1, Math.min(50, columns - 2))
    const content = 3 + 4 * this.count
    this.inset = rows - bottom >= content + 2 && width >= 14 ? 1 : 0
    const height = Math.min(content + 2 * this.inset, Math.max(1, rows - bottom))
    this.width = width
    this.height = height
    this.bottom = bottom
    this.scroll(0)
    return { left: columns - width - 1, top: rows - bottom - height, width, height }
  }

  protected override destroySelf(): void {
    this.header.dispose()
    super.destroySelf()
  }

  private drawHeader(buf: OptimizedBuffer, x: number, y: number, cells: number, fg: string, dim: string, bg: string): void {
    const kind = usageIcon(this.provider)
    const row = { kind: "usage", icon: kind, profile: this.account } as const
    const { id, label } = this.account
    const ink = kind ? usageInk(kind, fg, currentTheme().type === "light") : fg
    if (this.header.supported && cells >= 20 && this.height >= 5) {
      const key = JSON.stringify([this.provider, id, label, ink, fg, dim])
      const painted = this.header.draw(x, y, cells, 2, key, (ctx, w, h) => {
        accountLogo(ctx, row, 16, h / 2, fg, bg)
        const room = w - 72
        const title = fit(this.provider, Math.floor(room / 10))
        ctx.font = font(17, 650)
        const titleWidth = ctx.measureText(title).width
        const stacked = !!label && titleWidth + 96 > room
        if (stacked) ctx.font = font(15, 650)
        ctx.fillStyle = fg
        ctx.fillText(title, 44, stacked ? 10 : h / 2, room)
        if (label) {
          const left = stacked ? 44 : 60 + titleWidth
          const available = w - 28 - left
          ctx.font = font(stacked ? 13 : 15)
          ctx.fillStyle = dim
          ctx.fillText(fit(label, Math.floor(available / 9)), left, stacked ? 27 : h / 2, available)
        }
        settingsIcon(ctx, "close", w - 10, h / 2, dim)
      }, bg)
      if (painted) {
        this.headerRows = 2
        return
      }
    }
    this.headerRows = 1
    this.header.hide()
    const logo = accountGlyph(row).trim()
    const offset = cells >= 8 ? text(buf, x, y, logo, 2, color(ink), color(bg), true) + 1 : 0
    const title = text(buf, x + offset, y, this.provider, cells - offset - 3, color(fg), color(bg), true)
    const left = offset + title + 2
    const available = cells - left - 3
    const badge = id && available >= 8 ? "[" + accountInitial(label) + "] " : ""
    text(buf, x + left, y, badge + label, available, color(dim), color(bg))
    text(buf, x + cells - 1, y, "×", 1, color(dim), color(bg))
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const palette = currentTheme().workspace
    const foreground = palette["composer.foreground"] ?? theme.bright
    const muted = palette["composer.placeholder"] ?? theme.dim
    const background = palette["composer.background"] ?? (currentTheme().type === "light" ? theme.panel : theme.input)
    const fg = color(foreground)
    const dim = color(muted)
    const bg = color(background)
    const accent = color(accentColor(this.accent))
    const content = this.width - 4
    if (content < 4 || this.height < 2) {
      this.header.hide()
      return
    }
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const x = this.x + 2
    if (this.inset) outline(buf, this.x, this.y, this.width, this.height, color(currentTheme().workspace.border ?? theme.border), bg)
    const top = this.y + this.inset
    const end = this.y + this.height - 1 - this.inset
    this.drawHeader(buf, x, top, content, foreground, muted, background)
    const rows = this.items.slice(this.first, this.first + this.count)
    rows.forEach((row, i) => {
      const y = top + 2 + i * 4
      if (y >= end) return
      const value = row.percent === null ? null : Math.round(row.percent)
      const span = row.window === "weekly" ? t("Weekly") : row.window || t("Usage")
      const used = (value === null ? "—" : value + "%") + " " + t("Used")
      text(buf, x, y, fit(span, Math.max(0, content - width(used) - 1)), content, fg, bg, true)
      if (content >= width(used)) text(buf, x + content - width(used), y, used, width(used), accent, bg, true)
      if (y + 1 >= end) return
      const filled = value === null ? 0 : Math.round(value * content / 100)
      text(buf, x, y + 1, "━".repeat(filled), content, accent, bg)
      text(buf, x + filled, y + 1, "─".repeat(content - filled), content - filled, dim, bg)
      if (y + 2 >= end) return
      const remaining = value === null ? "—" : (100 - value) + "% " + t("Remaining")
      text(buf, x, y + 2, remaining, content, dim, bg)
      if (row.resetsAt === undefined) return
      const date = new Date(row.resetsAt * 1000)
      if (!Number.isFinite(date.valueOf())) return
      const digits = (value: number) => String(value).padStart(2, "0")
      const reset = t("Resets {0}", `${digits(date.getMonth() + 1)}/${digits(date.getDate())} ${digits(date.getHours())}:${digits(date.getMinutes())}`)
      if (width(reset) + width(remaining) < content) text(buf, x + content - width(reset), y + 2, reset, width(reset), dim, bg)
    })
    const more = this.items.length > this.count ? "  " + (this.first + 1) + " / " + this.items.length : ""
    text(buf, x, end, t("Provider Accounts") + more, content - 2, accent, bg)
    text(buf, x + content - 1, end, "↻", 1, fg, bg, true)
  }
}
