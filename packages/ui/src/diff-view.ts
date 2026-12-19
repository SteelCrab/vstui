// One comparison is visible at a time, with one scroll position for both sides.
import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { DiffResult, SettingValue } from "@vstui/protocol"
import { DiffModel, diffText, labels, type DiffCommand, type DiffTab } from "./diff-editor"
import { chars, fill, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { RpcClient } from "./rpc"
import { plainName } from "./symbols"
import { color, theme } from "./theme"

const SPLIT_WIDTH = 92
type Settings = Record<string, SettingValue>
type Action = DiffCommand | { row: number } | { scroll: number }

/** The part between matching grapheme prefixes and suffixes. */
function changed(a: string, b: string): [number, string] {
  const left = chars(a)
  const right = chars(b)
  const n = Math.min(left.length, right.length)
  let start = 0
  let end = 0
  while (start < n && left[start] === right[start]) start++
  while (start + end < n && left[left.length - end - 1] === right[right.length - end - 1]) end++
  return [width(left.slice(0, start).join("")), left.slice(start, left.length - end).join("")]
}

export class DiffView extends Renderable {
  model: DiffModel | null = null
  private tab: DiffTab | null = null
  private settings: Settings = {}
  private trim = false
  private message = ""
  private pending = 0
  private controls: { from: number; to: number; command: DiffCommand }[] = []

  constructor(ctx: RenderContext, private readonly rpc: RpcClient, input: (action: Action) => void) {
    super(ctx, { flexGrow: 1, width: "100%" })
    this.onMouseDown = e => {
      if (e.button !== 0) return
      const row = e.y - this.y
      if (row === this.height - 1) {
        const button = this.controls.find(b => e.x - this.x >= b.from && e.x - this.x < b.to)
        if (button) input(button.command)
      } else if (row > 0) input({ row: row - 1 })
    }
    this.onMouseScroll = e => {
      const dir = e.scroll?.direction
      if (dir === "up" || dir === "down") input({ scroll: dir === "up" ? -3 : 3 })
    }
  }

  show(tab: DiffTab | null, settings: Settings): void {
    this.settings = settings
    const trim = tab?.trim ?? (settings["diffEditor.ignoreTrimWhitespace"] !== false)
    if (this.tab === tab && this.trim === trim) return
    if (this.tab && this.model) {
      this.tab.cursor = this.model.cursor
      this.tab.horizontal = this.model.horizontal
    }
    this.tab = tab
    this.trim = trim
    this.model = null
    this.visible = !!tab
    this.refresh()
  }

  refresh(): void {
    const tab = this.tab
    const seq = ++this.pending
    if (!tab) return
    if (tab.clean) {
      this.model = null
      this.message = t("No differences")
      this.requestRender()
      return
    }
    if (!this.model) this.message = t("Comparing files...")
    void this.rpc.call("diff/compare", { source: tab.source, ignoreTrimWhitespace: this.trim }).then(
      result => {
        if (seq !== this.pending || this.isDestroyed) return
        this.load(tab, result)
        this.requestRender()
      },
      error => {
        if (seq !== this.pending || this.isDestroyed) return
        this.model = null
        this.message = plainName(error instanceof Error ? error.message : String(error))
        this.requestRender()
      },
    )
  }

  private load(tab: DiffTab, result: DiffResult): void {
    if (result.kind !== "text") {
      this.model = null
      this.message = result.kind === "binary" ? t("Cannot compare binary files.") : t("File too large to compare.")
      return
    }
    const cursor = this.model?.cursor ?? tab.cursor
    const model = new DiffModel(result)
    model.horizontal = this.model?.horizontal ?? tab.horizontal ?? 0
    this.model = model
    this.layoutRows()
    if (cursor !== undefined) model.move(cursor, true)
    this.message = model.changes.length ? "" : t("No differences")
  }

  private layoutRows(): void {
    const split = this.tab?.split ?? (this.settings["diffEditor.renderSideBySide"] !== false &&
      (this.width >= SPLIT_WIDTH || this.settings["diffEditor.useInlineViewWhenSpaceIsLimited"] === false))
    this.model?.layout(split && this.width >= 24, this.height - 2)
  }

  command(command: DiffCommand): void {
    if (!this.tab) return
    switch (command) {
      case "previous": this.model?.jump(-1); break
      case "next": this.model?.jump(1); break
      case "layout": this.tab.split = !this.model?.split; break
      case "whitespace": this.tab.trim = !this.trim; break
      case "refresh": this.refresh(); break
    }
  }

  key(k: KeyInput): void {
    const m = this.model
    if (!m) return
    switch (k.name) {
      case "up": m.move(m.cursor - 1); break
      case "down": m.move(m.cursor + 1); break
      case "pageup": m.move(m.cursor - m.height); break
      case "pagedown": m.move(m.cursor + m.height); break
      case "home": m.move(0); m.horizontal = 0; break
      case "end": m.move(m.length - 1); break
      case "left": m.horizontal = Math.max(0, m.horizontal - 8); break
      case "right": m.horizontal += 8; break
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const tab = this.tab
    if (!tab || this.width < 1 || this.height < 1) return
    this._ctx.setCursorPosition(0, 0, false)
    this.layoutRows()
    const m = this.model
    const [left, right] = labels(tab)
    const mid = Math.floor(this.width / 2)
    const bg = color(theme.bg)
    const panel = color(theme.panel)
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x, this.y, this.width, 1, panel)
    if (m?.split) {
      text(buf, this.x + 1, this.y, "−  " + left, mid - 2, color(theme.deleted), panel, true)
      text(buf, this.x + mid + 2, this.y, "+  " + right, this.width - mid - 3, color(theme.added), panel, true)
    } else {
      text(buf, this.x + 1, this.y, left + "  →  " + right, this.width - 2, color(theme.bright), panel, true)
    }
    if (m) {
      const end = Math.min(m.length, m.top + this.height - 2)
      for (let n = m.top; n < end; n++) {
        const row = m.row(n)
        const y = this.y + 1 + n - m.top
        const cursor = m.cursor === n
        if (m.split) {
          this.line(buf, m, y, 0, mid, true, row.left, row.right, row.changed, cursor)
          text(buf, this.x + mid, y, "│", 1, color(theme.border), bg)
          this.line(buf, m, y, mid + 1, this.width - mid - 1, false, row.right, row.left, row.changed, cursor)
        } else {
          this.line(buf, m, y, 0, this.width, row.right === null, row.right ?? row.left, row.pair, row.changed, cursor)
        }
      }
    }
    this.footer(buf, m)
  }

  private line(buf: OptimizedBuffer, m: DiffModel, y: number, x: number, room: number, left: boolean,
               index: number | null, pair: number | null, change: boolean, cursor: boolean): void {
    const lines = left ? m.left : m.right
    const bg = color(index === null ? theme.panel : change ? left ? theme.diffRemoved : theme.diffAdded : cursor ? theme.currentLine : theme.bg)
    const ink = color(change ? left ? theme.deleted : theme.added : theme.lineNumber)
    x += this.x
    fill(buf, x, y, room, 1, bg)
    if (cursor) text(buf, x, y, "▸", room, color(theme.accent), bg)
    if (index === null) return
    const digits = Math.max(2, String(Math.max(m.left.length, m.right.length)).length)
    const gutter = digits + 4
    const mark = change ? left ? "−" : "+" : " "
    text(buf, x + 1, y, String(index + 1).padStart(digits) + " " + mark, room - 1, ink, bg)
    const cells = room - gutter
    if (cells <= 0) return
    const tabSize = Number(this.settings["editor.tabSize"]) || 4
    const clip = (s: string) => diffText(s, m.horizontal, cells, tabSize)
    const s = clip(lines[index]!)
    const fg = color(theme.fg)
    x += gutter
    text(buf, x, y, s, cells, fg, bg)
    if (change && pair !== null) {
      const other = (left ? m.right : m.left)[pair]!
      const [start, part] = changed(s, clip(other))
      if (part) text(buf, x + start, y, part, cells - start, fg, color(left ? theme.diffRemoveText : theme.diffAddText), true)
    }
    const raw = left ? m.result.original : m.result.modified
    if (index === lines.length - 1 && !raw.endsWith("\n")) {
      const used = width(s)
      text(buf, x + used, y, " ∅", cells - used, color(theme.dim), bg)
    }
  }

  private footer(buf: OptimizedBuffer, m: DiffModel | null): void {
    const y = this.y + this.height - 1
    const bg = color(theme.panel)
    fill(buf, this.x, y, this.width, 1, bg)
    this.controls = []
    let x = 1
    const draw = (s: string, ink: string, command?: DiffCommand) => {
      if (command && x + width(s) > this.width) return
      const used = text(buf, this.x + x, y, s, this.width - x, color(ink), bg, true)
      if (command) this.controls.push({ from: x, to: x + used, command })
      x += used + 2
    }
    if (this.message) draw(this.message, theme.bright)
    if (!m) return
    if (m.changes.length) {
      draw(Math.max(1, m.index() + 1) + " / " + m.changes.length, theme.bright)
      draw("+" + m.added, theme.added)
      draw("−" + m.removed, theme.deleted)
      draw("P ↑", theme.accent, "previous")
      draw("N ↓", theme.accent, "next")
    }
    draw("Tab " + (m.split ? t("Inline") : t("Side by Side")), theme.accent, "layout")
    draw("↵ " + t("Open File"), theme.accent, "open")
    draw(this.trim ? t("Ignore Whitespace") : t("Show Whitespace"), theme.dim, "whitespace")
  }
}
