// The agents view in the sidebar: a chat with a coding agent (VS Code's
// Chat view in agent mode). The transcript is on top, the prompt below.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { AgentEvent } from "@vstui/protocol"
import { fill, fit, text, width } from "./draw"
import type { KeyInput } from "./keymap"
import { LineInput } from "./line-input"
import { wrap } from "./settings-view"
import { color, theme } from "./theme"

export type AgentEntry =
  | { kind: "user"; text: string; context: string | null }
  | { kind: "agent"; text: string }
  | { kind: "tool"; name: string; detail: string }
  | { kind: "error"; text: string }
  | { kind: "note"; text: string }

export type LineStyle = "user" | "context" | "agent" | "tool" | "error" | "note" | "working" | "hint"
export type TranscriptLine = { text: string; style: LineStyle }

/** What a key in the agents view asks the workbench to do. */
export type AgentsIntent = { kind: "send"; prompt: string } | { kind: "stop" } | { kind: "close" }

const TAB = "    "
/** Terminal escape sequences (colors, cursor moves) in an agent's output. */
const ESCAPES = /\u001b(\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(\u0007|\u001b\\)|[@-Z\\-_])/g
/** Control chars other than the line break. */
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g

/** Output as text: no escapes, no carriage returns or bells, tabs as spaces. */
function clean(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\t/g, TAB).replace(ESCAPES, "").replace(CONTROLS, "")
}

/** Lines of at most `max` cells. Line breaks and indentation stay; a long
 * line breaks at its last space that fits, a long word is cut. */
export function wrapText(s: string, max: number): string[] {
  const out: string[] = []
  for (const line of s.replace(/\t/g, TAB).replace(/\n$/, "").split("\n")) {
    let rest = [...line]
    while (width(rest.join("")) > max) {
      let cut = 0
      while (cut < rest.length && width(rest.slice(0, cut + 1).join("")) <= max) cut++
      const indent = rest.findIndex((c) => c !== " ")
      const space = rest.lastIndexOf(" ", cut)
      if (space > indent && space > 0) {
        out.push(rest.slice(0, space).join(""))
        rest = rest.slice(space + 1)
      } else {
        out.push(rest.slice(0, Math.max(1, cut)).join(""))
        rest = rest.slice(Math.max(1, cut))
      }
    }
    out.push(rest.join(""))
  }
  return out
}

/** The agent's name for the hint and the input's placeholder. */
export function providerName(provider: string, customCommand: string[]): string {
  if (provider === "codex") return "Codex"
  if (provider === "custom") return customCommand[0]?.split("/").pop() || "a custom command"
  return "Claude Code"
}

export class AgentsModel {
  readonly input = new LineInput()
  entries: AgentEntry[] = []
  /** The turn that runs and when it started, in ms. */
  running: { turn: number; since: number } | null = null
  /** The agent's name, for the hint. */
  provider = "Claude Code"
  /** The first transcript line shown; null follows the bottom. */
  private top: number | null = null
  /** The size last shown, for scrolling by keys. */
  private size = { width: 1, height: 1 }

  /** Starts showing a turn: the person's message and its context. */
  begin(turn: number, prompt: string, context: string | null, now: number): void {
    this.entries.push({ kind: "user", text: prompt, context })
    this.running = { turn, since: now }
    this.top = null
  }

  /** Adds an event of the running turn. Events of other turns are old. */
  apply(turn: number, event: AgentEvent, _now: number): void {
    if (this.running?.turn !== turn) return
    const last = this.entries.at(-1)
    switch (event.type) {
      case "text": {
        const text = clean(event.text)
        if (last?.kind === "agent") last.text += text
        else if (text.trim()) this.entries.push({ kind: "agent", text: text.replace(/^\n+/, "") })
        return
      }
      case "tool":
        this.entries.push({ kind: "tool", name: event.name, detail: clean(event.detail) })
        return
      case "error":
        this.entries.push({ kind: "error", text: clean(event.message) })
        return
      case "done":
        if (event.stopped) this.entries.push({ kind: "note", text: "Stopped." })
        this.running = null
        return
    }
  }

  /** Forgets the chat. */
  clear(): void {
    this.entries = []
    this.running = null
    this.top = null
  }

  /** Every line of the transcript at `width` cells. */
  lines(width: number, now: number): TranscriptLine[] {
    const w = Math.max(1, width)
    if (this.entries.length === 0) return this.hint(w)
    const out: TranscriptLine[] = []
    const add = (text: string, style: LineStyle) => out.push({ text, style })
    this.entries.forEach((entry, i) => {
      switch (entry.kind) {
        case "user":
          if (i > 0) add("", "agent")
          wrapText(entry.text, Math.max(1, w - 2)).forEach((line, j) => add(`${j === 0 ? "›" : " "} ${line}`, "user"))
          if (entry.context) add(fit(`  ↳ ${entry.context}`, w), "context")
          add("", "agent")
          return
        case "agent":
          for (const line of wrapText(entry.text.replace(/\n+$/, ""), w)) add(line, "agent")
          return
        case "tool":
          add(fit(`• ${entry.name} ${entry.detail}`.trimEnd(), w), "tool")
          return
        case "error":
          for (const line of wrapText(entry.text, w)) add(line, "error")
          return
        case "note":
          add(entry.text, "note")
          return
      }
    })
    if (this.running) add(`Working… ${Math.max(0, Math.floor((now - this.running.since) / 1000))}s`, "working")
    return out
  }

  private hint(w: number): TranscriptLine[] {
    const about = `Ask ${this.provider} to work in this workspace. It reads and edits files and runs commands here.`
    const keys = "Enter sends. Escape stops the agent. PageUp and PageDown scroll."
    return [...wrap(about, w), "", ...wrap(keys, w)].map((text) => ({ text, style: "hint" }))
  }

  /** The lines that fit in `height` rows: the last ones, unless scrolled up. */
  visible(width: number, height: number, now: number): TranscriptLine[] {
    this.size = { width, height }
    const lines = this.lines(width, now)
    const bottom = Math.max(0, lines.length - height)
    if (this.top !== null && this.top >= bottom) this.top = null
    return lines.slice(this.top ?? bottom, (this.top ?? bottom) + height)
  }

  /** Scrolls by `delta` lines; reaching the bottom follows it again. */
  scroll(delta: number): void {
    const { width, height } = this.size
    const bottom = Math.max(0, this.lines(width, Date.now()).length - height)
    const top = Math.max(0, Math.min(bottom, (this.top ?? bottom) + delta))
    this.top = top >= bottom ? null : top
  }

  key(k: KeyInput): AgentsIntent | null {
    switch (k.name) {
      case "return":
      case "enter": {
        const prompt = this.input.text.trim()
        return prompt ? { kind: "send", prompt } : null
      }
      case "escape":
        return this.running ? { kind: "stop" } : { kind: "close" }
      case "pageup":
      case "pagedown":
        this.scroll((k.name === "pageup" ? -1 : 1) * Math.max(1, this.size.height - 1))
        return null
    }
    this.input.key(k)
    return null
  }
}

const STYLE_COLORS: Record<LineStyle, keyof typeof theme> = {
  user: "bright",
  context: "dim",
  agent: "fg",
  tool: "dim",
  error: "error",
  note: "dim",
  working: "accent",
  hint: "dim",
}

export type AgentsEvents = {
  /** A click in the view: the input takes the keys. */
  focus: () => void
}

export class AgentsView extends Renderable {
  hasFocus = false

  constructor(
    ctx: RenderContext,
    private readonly model: AgentsModel,
    events: AgentsEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button === 0) events.focus()
    }
    this.onMouseScroll = (e) => {
      this.model.scroll(e.scroll?.direction === "up" ? -3 : 3)
      this.requestRender()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, "AGENTS", w - 1, color(theme.fg), bg, true)
    const rows = Math.max(0, this.height - 2)
    this.model.visible(w - 2, rows, Date.now()).forEach((line, i) => {
      text(buf, this.x + 1, this.y + 1 + i, line.text, w - 2, color(theme[STYLE_COLORS[line.style]]), bg)
    })
    this.drawInput(buf, w)
  }

  private drawInput(buf: OptimizedBuffer, w: number): void {
    const y = this.y + this.height - 1
    const fieldBg = color(this.hasFocus ? theme.inputFocused : theme.input)
    fill(buf, this.x + 1, y, w - 2, 1, fieldBg)
    const view = this.model.input.view(w - 3)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 1, y, `Ask ${this.model.provider}`, w - 2, color(theme.faint), fieldBg)
    if (this.hasFocus) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }
}
