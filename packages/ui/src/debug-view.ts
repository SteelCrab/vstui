// The RUN AND DEBUG view in the sidebar, and the debug toolbar that floats
// over the editor's tab row while a session runs (VS Code's default
// `debug.toolBarLocation`).

import { Renderable, type OptimizedBuffer, type RenderContext, type RGBA } from "@opentui/core"
import type { DebugState } from "@vstui/protocol"
import { basename } from "node:path"
import type { DebugIntent } from "./debug-commands"
import { rowText, sectionTitle, watchValue, type DebugRow, type DebugViewModel } from "./debug-model"
import { fill, text, width } from "./draw"
import type { ThemeField } from "./color-theme"
import { t, upper } from "./l10n"
import { color, theme } from "./theme"

export class DebugView extends Renderable {
  hasFocus = false
  private scrollTop = 0
  /** Rows above the list: the title. */
  private static readonly HEADER = 1

  constructor(
    ctx: RenderContext,
    private readonly model: DebugViewModel,
    events: { row: (index: number, col: number) => void },
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      const row = e.y - this.y - DebugView.HEADER
      if (e.button === 0 && row >= 0) events.row(row + this.scrollTop, e.x - this.x)
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, upper(t("Run and Debug")), w - 1, color(theme.fg), bg, true)

    const rows = this.model.rows()
    const selected = this.model.selected
    const visible = this.height - DebugView.HEADER
    if (selected < this.scrollTop) this.scrollTop = selected
    if (selected >= this.scrollTop + visible) this.scrollTop = selected - visible + 1
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, rows.length - visible))
    for (let i = 0; i < visible; i++) {
      const index = this.scrollTop + i
      const row = rows[index]
      if (!row) break
      const y = this.y + DebugView.HEADER + i
      const on = index === selected && row.kind !== "section"
      const rowBg = color(on ? (this.hasFocus ? theme.treeSelectedFocused : theme.treeSelected) : theme.panel)
      fill(buf, this.x, y, w, 1, rowBg)
      this.drawRow(buf, row, y, w, rowBg, on)
    }
  }

  private drawRow(buf: OptimizedBuffer, row: DebugRow, y: number, w: number, bg: RGBA, on: boolean): void {
    const fg = color(theme.fg)
    const dim = color(theme.dim)
    // The focused selected row is in the list's selection color, as VS Code draws it.
    const selected = on && this.hasFocus
    const put = (x: number, s: string, c: RGBA, bold = false) =>
      x + text(buf, this.x + x, y, s, w - x, selected ? color(theme.listSelectionFg) : c, bg, bold)
    switch (row.kind) {
      case "config": {
        const x = put(1, "▷ ", color(theme.debugStart))
        put(x, `${row.config.name} ▾`, fg)
        return
      }
      case "note":
        put(1, row.text, dim)
        return
      case "openLaunch":
        put(1, t("Create a launch.json File"), color(theme.accent))
        return
      case "section":
        fill(buf, this.x, y, w, 1, color(theme.border))
        text(buf, this.x + 1, y, `${row.open ? "▾" : "▸"} ${sectionTitle(row.section)}`, w - 1, color(theme.fg), color(theme.border), true)
        return
      case "scope":
        put(2, rowText(row), fg)
        return
      case "variable": {
        const v = row.variable
        let x = put(2 + row.depth * 2, v.reference > 0 ? (row.open ? "▾ " : "▸ ") : "  ", dim)
        x = put(x, v.name, color(theme.debugName))
        x = put(x, ": ", fg)
        put(x, v.value, color(valueColor(v.value, v.type)))
        return
      }
      case "loading":
        put(4 + row.depth * 2, t("loading…"), dim)
        return
      case "watch": {
        let x = put(2, row.watch.reference > 0 ? (row.open ? "▾ " : "▸ ") : "  ", dim)
        x = put(x, row.watch.expression, color(theme.debugName))
        x = put(x, ": ", fg)
        const value = watchValue(row.watch)
        put(x, value, row.watch.value === null ? dim : color(valueColor(value, null)))
        return
      }
      case "addWatch":
        put(4, `+ ${t("Add Expression")}`, dim)
        return
      case "editWatch": {
        const field = color(theme.inputFocused)
        fill(buf, this.x + 3, y, w - 3, 1, field)
        const view = this.model.editing!.input.view(Math.max(1, w - 5))
        buf.drawText(view.text, this.x + 4, y, color(theme.bright), field)
        if (this.hasFocus) this._ctx.setCursorPosition(this.x + 4 + view.cursor + 1, y + 1, true)
        return
      }
      case "thread": {
        const x = put(2, `${row.current ? "▾ " : "  "}${row.thread.name}`, fg)
        if (row.current && row.reason) put(x + 1, upper(t("Paused on {0}", row.reason)), dim)
        return
      }
      case "frame": {
        const marker = row.selected ? "→ " : "  "
        let x = put(4, marker, color(theme.stackFrame))
        x = put(x, row.frame.name, row.frame.path ? fg : dim)
        if (row.frame.path) put(x + 1, `${basename(row.frame.path)}:${row.frame.line}`, dim)
        return
      }
      case "breakpoint": {
        const b = row.breakpoint
        let x = put(2, b.enabled ? "☑ " : "☐ ", fg)
        x = put(x, breakpointGlyph(b.logMessage !== null, b.condition !== null || b.hitCondition !== null) + " ", color(breakpointColor(b)))
        x = put(x, basename(b.path), b.enabled ? fg : dim)
        x = put(x + 1, String(b.line), dim)
        const detail = b.condition ?? b.hitCondition ?? b.logMessage ?? (b.message && !b.verified ? b.message : null)
        if (detail) put(x + 1, detail, dim)
        return
      }
    }
  }
}

/** Where breakpoints are drawn: ● plain, ◆ logpoint, ◐ with a condition. */
export function breakpointGlyph(log: boolean, condition: boolean): string {
  return log ? "◆" : condition ? "◐" : "●"
}

/** Red; gray when disabled, or when the adapter could not set it. */
export function breakpointColor(b: { enabled: boolean; verified: boolean }, debugging = true): string {
  if (!b.enabled) return theme.breakpointDisabled
  return b.verified || !debugging ? theme.breakpoint : theme.breakpointUnverified
}

/** VS Code's colors of values in the debug views. */
function valueColor(value: string, type: string | null): string {
  if (/^-?\d/.test(value)) return theme.debugNumber
  if (value === "true" || value === "false" || type === "bool") return theme.debugBoolean
  if (/^["']/.test(value)) return theme.debugString
  return theme.debugValue
}

/** `title` is the button's tooltip, in the display language. */
type Button = { intent: DebugIntent; glyph: { nerd: string; unicode: string }; color: ThemeField; title: () => string }

const BUTTONS = {
  continue: { intent: "continue", glyph: { nerd: "", unicode: "▶" }, color: "debugContinue", title: () => t("Continue (F5)") },
  pause: { intent: "pause", glyph: { nerd: "", unicode: "‖" }, color: "debugPause", title: () => t("Pause (F6)") },
  stepOver: { intent: "stepOver", glyph: { nerd: "", unicode: "↷" }, color: "debugStepOver", title: () => t("Step Over (F10)") },
  stepInto: { intent: "stepInto", glyph: { nerd: "", unicode: "↓" }, color: "debugStepInto", title: () => t("Step Into (F11)") },
  stepOut: { intent: "stepOut", glyph: { nerd: "", unicode: "↑" }, color: "debugStepOut", title: () => t("Step Out (Shift+F11)") },
  restart: { intent: "restart", glyph: { nerd: "", unicode: "↻" }, color: "debugRestart", title: () => t("Restart (Ctrl+Shift+F5)") },
  stop: { intent: "stop", glyph: { nerd: "", unicode: "■" }, color: "debugStop", title: () => t("Stop (Shift+F5)") },
} satisfies Record<string, Button>

/** Cells per button: the icon between spaces, for icons drawn two cells wide. */
const BUTTON_WIDTH = 3

/** The buttons for a session's state: Continue while stopped, Pause while running. */
export function toolbarButtons(state: DebugState): Button[] {
  const stopped = state.session?.state === "stopped"
  return [stopped ? BUTTONS.continue : BUTTONS.pause, BUTTONS.stepOver, BUTTONS.stepInto, BUTTONS.stepOut, BUTTONS.restart, BUTTONS.stop]
}

export const TOOLBAR_WIDTH = 6 * BUTTON_WIDTH + 2

export class DebugToolbar extends Renderable {
  state: DebugState | null = null

  constructor(
    ctx: RenderContext,
    private readonly nerd: boolean,
    events: { action: (intent: DebugIntent) => void },
  ) {
    super(ctx, { position: "absolute", top: 0, right: 0, width: TOOLBAR_WIDTH, height: 1, zIndex: 12, visible: false })
    this.onMouseDown = (e) => {
      const index = Math.floor((e.x - this.x - 1) / BUTTON_WIDTH)
      const button = this.state ? toolbarButtons(this.state)[index] : undefined
      if (e.button === 0 && button && this.enabled(button)) events.action(button.intent)
    }
  }

  private enabled(button: Button): boolean {
    const stopped = this.state?.session?.state === "stopped"
    return stopped || !["stepOver", "stepInto", "stepOut"].includes(button.intent)
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    if (!this.state?.session) return
    const bg = color(theme.debugToolBar)
    fill(buf, this.x, this.y, this.width, 1, bg)
    buf.drawText("⋮", this.x, this.y, color(theme.dim), bg)
    toolbarButtons(this.state).forEach((button, i) => {
      const glyph = this.nerd ? button.glyph.nerd : button.glyph.unicode
      const fg = color(this.enabled(button) ? theme[button.color] : theme.faint)
      const x = this.x + 1 + i * BUTTON_WIDTH + 1
      if (width(glyph) <= 2) buf.drawText(glyph, x, this.y, fg, bg)
    })
  }
}
