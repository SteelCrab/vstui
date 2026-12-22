import type { SKRSContext2D } from "@napi-rs/canvas"
import { accountBadge } from "./account-badge"
import { fit } from "./draw"
import type { PickerItem } from "./picker"
import type { ProviderStatus } from "./provider-updates"
import { currentTheme } from "./theme"
import { usageGlyphs, usageInk, usageLogo, type UsageIcon } from "./usage-icons"
import { font, popupFont, roundedBox } from "./workspace-graphic"
import { settingsIcon } from "./workspace-settings-icons"

export type AccountRow = {
  kind: "profile" | "usage" | "add" | "action" | "refresh"
  icon?: UsageIcon
  profile?: { id: string; label: string }
  active?: boolean
  cli?: ProviderStatus
  quota?: { window: string; percent: number | null }
}

export function accountDetail(item: PickerItem): string | undefined {
  const update = item.account?.cli?.update
  if (!update) return item.detail
  if (item.account?.kind === "action") return update.installed + " → " + update.latest
  return "↑ " + update.latest + (item.account?.active && item.detail ? " · " + item.detail : "")
}

export function accountGlyph(row: AccountRow): string {
  if (row.kind === "refresh") return " ↻"
  return row.icon ? usageGlyphs[row.icon][0]! : " ◇"
}

export function accountLogo(ctx: SKRSContext2D, row: AccountRow, x: number, y: number, ink: string, bg: string): void {
  if (row.icon) usageLogo(ctx, row.icon, x, y, usageInk(row.icon, ink, currentTheme().type === "light"), 28)
  else settingsIcon(ctx, "provider", x, y, ink)
  if (row.profile) accountBadge(ctx, x + 11, y + 8, row.profile.id, row.profile.label, bg)
}

type RowStyle = { ink: string; bg: string; muted: string; accent: string; selected: boolean }

export function drawAccountRow(ctx: SKRSContext2D, row: AccountRow, item: PickerItem, w: number, y: number, style: RowStyle): void {
  const { ink, bg, muted, accent, selected } = style
  const start = row.kind === "action" ? 26 : 66
  if (row.kind === "refresh") {
    ctx.textAlign = "center"
    ctx.font = font(22)
    ctx.fillStyle = accent
    ctx.fillText("↻", 36, y)
  } else if (row.kind !== "action") accountLogo(ctx, row, 36, y, ink, bg)

  let end = w - 26
  ctx.textAlign = "right"
  ctx.font = popupFont("detail")
  ctx.fillStyle = muted
  const { quota } = row
  if (row.kind === "profile" || row.kind === "usage") {
    const value = quota?.percent ?? null
    ctx.fillText(value === null ? "—" : Math.round(value) + "%", end, y, 53)
    end -= 62
    if (w >= 530) {
      if (value !== null) {
        ctx.save()
        ctx.globalAlpha = 0.14
        roundedBox(ctx, end - 72, y - 3, 72, 6, 3, muted)
        ctx.restore()
        if (value > 0) roundedBox(ctx, end - 72, y - 3, Math.max(2, value * 0.72), 6, 3, accent)
      }
      end -= 84
    }
    if (w >= 420) {
      ctx.fillStyle = muted
      if (quota?.window) ctx.fillText(fit(quota.window, 10), end, y, 70)
      end -= 82
    }
  } else if (row.kind === "action") {
    settingsIcon(ctx, "next", w - 32, y, muted)
    end -= 32
  }
  const detail = accountDetail(item)
  if (detail && (row.cli?.update || row.active || end - start >= 240)) {
    const room = Math.max(0, Math.min(row.cli?.update ? 170 : 130, end - start - 120))
    ctx.fillStyle = row.active || row.cli?.update ? accent : muted
    ctx.fillText(detail, end, y, room)
    end -= Math.min(room, ctx.measureText(detail).width) + 18
  }
  ctx.textAlign = "left"
  ctx.font = popupFont("label", selected)
  ctx.fillStyle = row.kind === "add" ? accent : ink
  ctx.fillText(fit(item.label, Math.floor((end - start) / 9)), start, y, end - start)
}
