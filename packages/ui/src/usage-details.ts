import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import { providerName } from "./accounts-ui"
import { accentColor } from "./chat-appearance"
import { fill, fit, outline, text, width } from "./draw"
import { t } from "./l10n"
import type { ModelUsage } from "./model-usage"
import { color, currentTheme, theme } from "./theme"

type DetailAction = "close" | "accounts" | "refresh"

/** Open just above the clicked usage strip, leaving the composer and drafts intact. */
export class UsageDetails extends Renderable {
  provider = ""
  accent = "coral"
  private account = ""
  private items: ModelUsage[] = []
  private first = 0
  private count = 1
  private inset = 0

  constructor(ctx: RenderContext, action: (value: DetailAction) => void) {
    super(ctx, { position: "absolute", width: 48, height: 7, right: 1, bottom: 1, zIndex: 18, visible: false })
    this.onMouseDown = e => {
      if (e.button !== 0) return
      if (e.y === this.y + this.inset) action(e.x >= this.x + this.width - 4 ? "close" : "accounts")
      if (e.y === this.y + this.height - 1 - this.inset) action(e.x >= this.x + this.width - 5 ? "refresh" : "accounts")
    }
    this.onMouseScroll = e => {
      if (e.scroll?.direction === "up" || e.scroll?.direction === "down") this.scroll(e.scroll.direction === "up" ? -1 : 1)
    }
  }

  show(name: string, account: string, accountId: string | undefined, items: ModelUsage[]): void {
    this.provider = providerName(name)
    this.account = account
    this.items = items.filter(row => providerName(row.name) === this.provider && row.accountId === accountId)
    this.first = 0
    this.visible = !!this.items.length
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

  protected override renderSelf(buf: OptimizedBuffer): void {
    const fg = color(currentTheme().workspace["composer.foreground"] ?? theme.bright)
    const dim = color(currentTheme().workspace["composer.placeholder"] ?? theme.dim)
    const bg = color(currentTheme().workspace["composer.background"] ?? (currentTheme().type === "light" ? theme.panel : theme.input))
    const accent = color(accentColor(this.accent))
    const content = this.width - 4
    if (content < 4 || this.height < 2) return
    fill(buf, this.x, this.y, this.width, this.height, bg)
    const x = this.x + 2
    if (this.inset) outline(buf, this.x, this.y, this.width, this.height, color(currentTheme().workspace.border ?? theme.border), bg)
    const top = this.y + this.inset
    const end = this.y + this.height - 1 - this.inset
    const title = text(buf, x, top, this.provider, content - 3, fg, bg, true)
    text(buf, x + title + 2, top, this.account, Math.max(0, content - title - 5), dim, bg)
    text(buf, x + content - 1, top, "×", 1, dim, bg)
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
