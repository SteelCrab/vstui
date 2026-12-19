import { Renderable, type OptimizedBuffer, type RGBA, type RenderContext } from "@opentui/core"
import { fill, fit, outline, text, width } from "../draw"
import type { KeyInput } from "../keymap"
import { t } from "../l10n"
import { color, currentTheme, theme } from "../theme"
import { Pixels, wordmark } from "./art"
import { boardHeight, boardWidth, fps, type Control, type Round } from "./game"
import { library } from "./library"
import { EchoKeys } from "./puzzles"

type Command = Control | "back" | "pause" | "restart" | number
type Hit = { x: number; y: number; w: number; h: number; command: Command }
const movement: Record<string, Control> = {
  left: "left", a: "left", right: "right", d: "right", up: "up", w: "up", down: "down", s: "down",
  space: "action", return: "action", enter: "action", u: "undo", backspace: "undo",
}
const arrows = { left: "←", up: "↑", right: "→", down: "↓" }

function palette() {
  const p = currentTheme().workspace
  return {
    bg: color(p["chat.background"] ?? theme.bg),
    panel: color(p["sidebar.background"] ?? theme.panel),
    selected: color(p["chat.userBackground"] ?? theme.treeSelected),
    line: color(p.border ?? theme.border),
    ink: color(p["chat.foreground"] ?? theme.fg),
    muted: color(p["chat.note"] ?? theme.dim),
    accent: color(p.accent ?? theme.accent),
    bright: color(p["chat.tool"] ?? theme.bright),
    error: color(p["chat.error"] ?? theme.error),
  }
}
type Palette = ReturnType<typeof palette>

function centered(buf: OptimizedBuffer, x: number, y: number, cells: number, value: string, ink: RGBA, bg: RGBA, bold = false): void {
  const label = fit(value, cells)
  text(buf, x + Math.floor((cells - width(label)) / 2), y, label, cells, ink, bg, bold)
}

export class ArcadeView extends Renderable {
  private readonly games = library()
  private readonly board = new Pixels(boardWidth, boardHeight)
  private readonly cover = new Pixels(14, 10)
  private readonly logo = new Pixels(41, 6)
  private selected = 0
  private round?: Round
  private phase: "ready" | "playing" | "paused" = "ready"
  private hits: Hit[] = []
  private hover?: Command
  private field?: { x: number; y: number; scale: number }

  constructor(ctx: RenderContext, private readonly exit: () => void) {
    super(ctx, { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", zIndex: 22, visible: false })
    ctx.on("blur", this.pauseGame)
    this.onMouseMove = e => {
      const hit = this.hit(e.x, e.y)
      if (hit === this.hover) return
      ctx.setMousePointer(hit === undefined ? "auto" : "pointer")
      this.hover = hit
      if (!this.round && typeof hit === "number") this.selected = hit
      this.requestRender()
    }
    this.onMouseOut = () => {
      if (this.hover !== undefined) ctx.setMousePointer("auto")
      this.hover = undefined
      this.requestRender()
    }
    this.onMouseDown = e => {
      if (e.button !== 0 || !this.visible) return
      const hit = this.hit(e.x, e.y)
      if (hit !== undefined) return this.dispatch(hit)
      if (!this.field || !this.round) return
      const { x, y, scale } = this.field
      const px = Math.floor((e.x - x) / scale)
      const py = Math.floor((e.y - y) * 2 / scale)
      if (px < 0 || px >= boardWidth || py < 0 || py >= boardHeight) return
      if (this.phase !== "playing" || this.round.result) return this.dispatch("action")
      this.round.tap(px, py)
      this.refresh()
    }
  }

  protected override destroySelf(): void {
    this._ctx.off("blur", this.pauseGame)
    super.destroySelf()
  }

  private hit(x: number, y: number): Command | undefined {
    return this.hits.find(h => x >= h.x && y >= h.y && x < h.x + h.w && y < h.y + h.h)?.command
  }

  open(): void {
    this.visible = true
    this.menu()
  }

  close(): void {
    this.visible = false
    this.menu()
  }

  private clearTargets(): void {
    if (this.hover !== undefined) this._ctx.setMousePointer("auto")
    this.hover = undefined
    this.field = undefined
    this.hits = []
  }

  private menu(): void {
    this.round = undefined
    this.clearTargets()
    this.refresh()
  }

  private start(index: number, replay = false): void {
    this.selected = index
    this.round = this.games[index]!.create()
    this.phase = !replay && this.round.ticking ? "ready" : "playing"
    this.clearTargets()
    this.refresh()
  }

  private readonly pauseGame = () => {
    if (this.visible && this.round && !this.round.result && this.phase === "playing") {
      this.phase = "paused"
      this.refresh()
    }
  }

  protected override onResize(): void {
    this.pauseGame()
  }

  private get tooSmall(): boolean {
    return this.width < boardWidth || this.height < boardHeight / 2 + 5
  }

  private refresh(): void {
    const running = this.visible && !this.tooSmall && this.phase === "playing" && this.round?.ticking && !this.round.result
    this.animationFps = running ? fps : undefined
    this.requestRender()
  }

  protected override onAnimationTick(_elapsed: number, ticks: number): void {
    if (ticks > fps) return this.pauseGame()
    const game = this.round
    if (!game || this.phase !== "playing") return
    for (let i = 0; i < ticks && game.ticking && !game.result; i++) game.tick?.()
    this.refresh()
  }

  private get columns(): number {
    return this.width >= 80 && this.height >= 19 ? 5 : 2
  }

  key(k: KeyInput): void {
    if (!this.visible || k.ctrl || k.meta || k.super || k.option) return
    const name = k.name.toLowerCase()
    if (name === "f2") return this.exit()
    if (name === "escape") return this.dispatch("back")
    const key = movement[name]
    if (!this.round) {
      if (/^[0-9]$/.test(name)) return this.start(name === "0" ? 9 : Number(name) - 1)
      if (key === "action") return this.start(this.selected)
      const step = key === "left" ? -1 : key === "right" ? 1 : key === "up" ? -this.columns : key === "down" ? this.columns : 0
      if (step || name === "tab") {
        const count = this.games.length
        this.selected = (this.selected + (step || (k.shift ? -1 : 1)) + count) % count
        this.requestRender()
      }
      return
    }
    if (name === "p") return this.dispatch("pause")
    if (name === "r") return this.dispatch("restart")
    if (key) this.dispatch(key)
  }

  private dispatch(command: Command): void {
    if (typeof command === "number") return this.start(command)
    if (!this.round && command === "action") return this.start(this.selected)
    if (command === "back") return this.round ? this.menu() : this.exit()
    if (!this.round || this.tooSmall) return
    if (command === "restart" || (this.round.result && command === "action")) return this.start(this.selected, true)
    if (this.round.result) return
    if (command === "pause") {
      if (this.phase === "ready") return
      this.phase = this.phase === "playing" ? "paused" : "playing"
    } else if (this.phase !== "playing") {
      if (command !== "action" && (this.phase === "paused" || !this.round.controls.includes(command))) return
      this.phase = "playing"
      if (command !== "action") this.round.input(command)
    } else this.round.input(command)
    this.refresh()
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    this.hits = []
    this.field = undefined
    const colors = palette()
    fill(buf, this.x, this.y, this.width, this.height, colors.bg)
    if (this.width < 2 || this.height < 2) return
    if (this.round) this.gameScreen(buf, colors, this.round)
    else this.gallery(buf, colors)
  }

  private button(buf: OptimizedBuffer, p: Palette, x: number, y: number, label: string, command: Command, selected = false): void {
    const cells = width(label) + 2
    const bright = selected || command === this.hover
    const surface = bright ? p.accent : p.selected
    fill(buf, x, y, cells, 1, surface)
    text(buf, x + 1, y, label, cells - 2, bright ? p.bg : p.ink, surface, true)
    this.hits.push({ x, y, w: cells, h: 1, command })
  }

  private gallery(buf: OptimizedBuffer, p: Palette): void {
    const cols = this.columns
    const area = Math.min(104, this.width - 2)
    const left = this.x + Math.floor((this.width - area) / 2)
    const wide = cols === 5
    const tall = wide && this.height >= 26
    const rows = this.games.length / cols
    const top = this.y + (tall ? 1 : 0)
    const close = "Esc " + t("Chat")
    if (area > width(close) + 4) this.button(buf, p, left + area - width(close) - 2, top, close, "back")
    const title = t("Mini Games")
    const counter = String(this.selected + 1).padStart(2, "0") + "/" + this.games.length
    const room = tall ? Math.floor((area - this.logo.width) / 2) : area - width(close) - 3
    text(buf, left, top, width(title) + 7 <= room ? title + "  " + counter : title, room, p.bright, p.bg, true)
    if (tall) {
      this.logo.clear(p.bg)
      this.logo.sprite(4, 1, wordmark.map(s => s.replaceAll("W", "M")))
      this.logo.sprite(3, 0, wordmark.map(s => s.replaceAll("W", currentTheme().type === "light" ? "I" : "W")))
      this.logo.draw(buf, this.x + Math.floor((this.width - this.logo.width) / 2), top)
    }
    const head = tall ? 5 : 2
    const available = this.height - head - 3
    const step = Math.max(1, Math.min(wide ? 10 : 4, Math.floor(available / rows)))
    const start = this.y + head + Math.max(0, Math.floor((available - step * rows) / 2))
    const stride = Math.floor(area / cols)
    const inner = this.x + Math.floor((this.width - stride * cols) / 2)
    const end = this.y + this.height
    for (const [i, game] of this.games.entries()) {
      const x = inner + i % cols * stride
      const y = start + Math.floor(i / cols) * step
      const w = stride - 1
      const h = step >= 4 ? step - 1 : step
      if (y + h > end || w < 2) continue
      const selected = i === this.selected
      const surface = selected ? p.selected : p.panel
      this.hits.push({ x, y, w, h, command: i })
      fill(buf, x, y, w, h, surface)
      const digit = String((i + 1) % 10)
      if (wide) {
        this.cover.clear(surface)
        this.cover.sprite(0, 0, game.art)
        this.cover.draw(buf, x + Math.floor((w - this.cover.width) / 2), y + (h >= 8 ? 1 : 0))
        text(buf, x + (h >= 8 || w >= 17 ? 1 : 0), y, digit, 1, selected ? p.bright : p.muted, surface, true)
        centered(buf, x, y + h - (h >= 7 ? 2 : 1), w, game.name, selected ? p.accent : p.ink, surface, true)
        if (h >= 7) text(buf, x, y + h - 1, "▄".repeat(w), w, selected ? p.accent : p.line, surface)
      } else {
        const row = y + Math.floor(h / 2)
        text(buf, x, row, " " + digit, w, selected ? p.bright : p.muted, surface, true)
        text(buf, x + 3, row, game.name, w - 3, selected ? p.accent : p.ink, surface, true)
        if (selected) fill(buf, x, y, 1, h, p.accent)
      }
    }
    const footer = start + step * rows
    if (footer < end) centered(buf, left, footer, area, this.games[this.selected]!.goal, p.ink, p.bg)
    if (footer + 1 < end) {
      const play = "Enter  " + t("Play")
      if (area >= width(play) + 2) this.button(buf, p, this.x + Math.floor((this.width - width(play) - 2) / 2), Math.min(end - 1, footer + 2), play, "action", true)
    }
  }

  private gameScreen(buf: OptimizedBuffer, p: Palette, game: Round): void {
    const info = this.games[this.selected]!
    if (this.tooSmall) {
      const label = "Esc " + t("Menu")
      if (this.width >= width(label) + 2) this.button(buf, p, this.x, this.y, label, "back")
      centered(buf, this.x, this.y + Math.floor(this.height / 2), this.width, t("Resize to at least 56 x 19"), p.ink, p.bg)
      return
    }
    const scale = this.width >= 2 * boardWidth && this.height >= boardHeight + 5 ? 2 : 1
    const cols = boardWidth * scale
    const rows = boardHeight * scale / 2
    const x = this.x + Math.floor((this.width - cols) / 2)
    const y = this.y + Math.floor((this.height - rows) / 2)
    const space = y - this.y
    const top = y - Math.min(4, space)
    const w = Math.min(this.width, Math.max(80, cols))
    const left = this.x + Math.floor((this.width - w) / 2)
    this.button(buf, p, left, top, "Esc " + t("Menu"), "back")
    centered(buf, left + 15, top, w - 30, info.name, p.accent, p.bg, true)
    const score = (game.lives === undefined ? "" : "♥ " + game.lives + "   ") + game.score + " / " + game.goal
    text(buf, left + w - width(score), top, score, width(score), p.bright, p.bg, true)
    centered(buf, left, y - (space >= 4 ? 2 : 1), w, info.goal, p.ink, p.bg)
    this.field = { x, y, scale }
    this.board.clear()
    game.paint(this.board)
    this.board.draw(buf, x, y, scale)
    if (this.phase !== "playing" || game.result) {
      const label = game.result ? (game.result === "won" ? t("You win!") : t("Game over")) : this.phase === "paused" ? t("Paused") : info.name
      const action = "Enter  " + (game.result ? t("Restart") : this.phase === "paused" ? t("Continue") : t("Play"))
      const box = Math.min(cols, Math.max(28, width(action) + 6, width(label) + 6))
      const bx = x + Math.floor((cols - box) / 2)
      const by = y + Math.floor((rows - 5) / 2)
      fill(buf, bx, by, box, 5, p.panel)
      const edge = game.result === "won" ? p.bright : game.result === "lost" ? p.error : p.accent
      outline(buf, bx, by, box, 5, edge, p.panel)
      centered(buf, bx, by + 1, box, game.result === "won" ? "★ " + label + " ★" : label, game.result ? edge : p.ink, p.panel, true)
      this.button(buf, p, bx + Math.floor((box - width(action) - 2) / 2), by + 3, action, "action", true)
    }
    const buttons: [string, Command][] = game.controls.map(key =>
      [key === "action" ? "Space" : key === "undo" ? "U " + t("Undo") : arrows[key], key])
    if (!game.result && this.phase !== "ready") buttons.push(["P " + (this.phase === "paused" ? t("Continue") : t("Pause")), "pause"])
    buttons.push(["R " + t("Restart"), "restart"])
    let length = buttons.reduce((n, [s]) => n + width(s) + 3, -1)
    for (const button of buttons) {
      if (length <= this.width) break
      if (!button[0].includes(" ")) continue
      length -= width(button[0]) - 1
      button[0] = button[0][0]!
    }
    let cursor = this.x + Math.floor((this.width - length) / 2)
    for (const [label, cmd] of buttons) {
      this.button(buf, p, cursor, y + rows + 1, label, cmd)
      cursor += width(label) + 3
    }
    if (game instanceof EchoKeys && this.phase === "playing" && !game.result) {
      centered(buf, left, y + rows, w, game.showing ? t("Remember the arrows") : t("Your turn"), p.bright, p.bg, true)
    }
  }
}
