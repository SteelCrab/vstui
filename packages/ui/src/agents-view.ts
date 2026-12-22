// The agents view in the sidebar: a chat with a coding agent (VS Code's
// Chat view in agent mode). The transcript is on top, the prompt below.

import { Renderable, type OptimizedBuffer, type RenderContext } from "@opentui/core"
import type { AgentEvent } from "@vstui/protocol"
import { PullRequestStatus } from "./pull-request"
import { chatMarkdown } from "./chat-markdown"
import { fill, fit, text, width, wrap } from "./draw"
import type { KeyInput } from "./keymap"
import { t, upper } from "./l10n"
import { LineInput } from "./line-input"
import { toolPicture, type ArtworkSource, type InlinePicture } from "./chat-artwork"
import { chatResources, THUMBNAIL_ROWS, type FileRange } from "./chat-resources"
import type { PreviewLine } from "./markdown-render"
import { color, theme } from "./theme"
import { type ChatWorker, WorkerGroup } from "./worker-group"

export type AgentEntry =
  | { kind: "user"; text: string; context: string | null; sentAt?: number; attachments?: { name: string; path?: string }[] }
  | { kind: "agent"; text: string; summary?: true }
  | { kind: "image"; source: InlinePicture }
  | { kind: "tool"; name: string; detail: string }
  | { kind: "error"; text: string }
  | { kind: "note"; text: string; group?: WorkerGroup }

export type LineStyle = "user" | "context" | "agent" | "tool" | "error" | "note" | "working" | "hint"
export type TranscriptLine = { text: string; entry?: AgentEntry; replyStart?: true; continued?: boolean; spaceBefore?: boolean; style: LineStyle; markdown?: PreviewLine
  group?: WorkerGroup; worker?: ChatWorker
  diagram?: { source: ArtworkSource; rows: number }
  files?: FileRange[]; previews?: ArtworkSource[]; thumbnail?: { source: ArtworkSource; offset: number }
}

/** What a key in the agents view asks the workbench to do. */
export type AgentsIntent = { kind: "send"; prompt: string } | { kind: "answer" } | { kind: "stop" } | { kind: "close" }

const TAB = "    "
/** Terminal escape sequences (colors, cursor moves) in an agent's output. */
const ESCAPES = /\u001b(\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(\u0007|\u001b\\)|[@-Z\\-_])/g
/** Control chars other than the line break. */
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g

/** Output as text: no escapes, no carriage returns or bells, tabs as spaces. */
export function clean(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\t/g, TAB).replace(ESCAPES, "").replace(CONTROLS, "")
}

/** The browser tool emits a standalone completion directive. Leave examples
 * in fenced code and malformed directives as written. */
export function browserStatus(text: string): string {
  if (!text.includes("::browser-complete{")) return text
  let fence = ""
  return text.split("\n").map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence) && line.trim() === marker) fence = ""
      return line
    }
    if (fence) return line
    const title = /^ {0,3}::browser-complete\{title=("(?:[^"\\]|\\.){1,512}")\}\s*$/.exec(line)?.[1]
    if (!title) return line
    try {
      const label = clean(JSON.parse(title)).replace(/\s+/g, " ").trim()
      if (label) return "✓ " + label
    } catch { /* Keep unrecognized syntax visible. */ }
    return line
  }).join("\n")
}

/** Lines of at most `max` cells. Line breaks and indentation stay; a long
 * line breaks at its last space that fits, a long word is cut. Each char
 * is measured once, so a long line takes linear time. */
export function wrapText(s: string, max: number, onWrap?: (row: number, droppedSpace: boolean) => void): string[] {
  const out: string[] = []
  for (const line of s.replace(/\t/g, TAB).replace(/\n$/, "").split("\n")) {
    const chars = [...line]
    const cells = chars.map((c) => width(c))
    let rest = cells.reduce((a, b) => a + b, 0)
    let lastWord = -1
    for (let i = chars.length - 1; i >= 0 && lastWord < 0; i--) if (chars[i] !== " ") lastWord = i
    let start = 0
    while (rest > max) {
      // The chars that fit, and the last space after the indentation at
      // which the line can break (the first char that does not fit counts).
      const spacesOnly = start > lastWord
      let word = false
      let space = -1
      let used = 0
      let end = start
      for (; end <= chars.length; end++) {
        if (end > start && chars[end] === " " && (word || spacesOnly)) space = end
        if (end === chars.length || used + cells[end]! > max) break
        if (chars[end] !== " ") word = true
        used += cells[end]!
      }
      const next = space > start ? space + 1 : start + Math.max(1, end - start)
      const stop = space > start ? space : next
      out.push(chars.slice(start, stop).join(""))
      onWrap?.(out.length, stop < next)
      for (let k = start; k < next; k++) rest -= cells[k]!
      start = next
    }
    out.push(chars.slice(start).join(""))
  }
  return out
}

/** The agent's name for the hint and the input's placeholder. */
export function providerName(provider: string, customCommand: string[]): string {
  if (provider === "codex") return "Codex"
  if (provider === "antigravity") return "Antigravity"
  if (provider === "opencode") return "OpenCode"
  if (provider === "custom") return customCommand[0]?.split("/").pop() || t("a custom command")
  return "Claude Code"
}

type TranscriptOptions = { showAgentName: boolean; showContext: boolean; workspace?: boolean; preview?: (source: ArtworkSource) => boolean }

export class AgentsModel {
  readonly input = new LineInput()
  entries: AgentEntry[] = []
  readonly pullRequest = new PullRequestStatus()
  showTools = false
  contextUsage?: { used: number; limit?: number; turnOnly?: boolean }
  /** Observations are scoped to this chat. Never pass them back as CLI arguments. */
  claudeVersion?: string
  reportedModel?: { id: string; requested?: string }
  /** The turn that runs and when it started, in ms. */
  running: { turn: number; since: number; model?: string; previousProfile?: { providerId: string; accountId?: string } } | null = null
  /** The agent's name, for the hint. */
  provider = "Claude Code"
  /** The first transcript line shown; null follows the bottom. */
  private top: number | null = null
  private readonly questionRows: number[] = []
  private target?: AgentEntry
  latestGroup?: WorkerGroup
  private inspectedGroup?: WorkerGroup
  currentQuestion = 0

  get questionCount(): number { return this.questionRows.length }

  /** Recompute the target from the next frame's wrapping and thumbnail heights. */
  jumpToQuestion(entry: AgentEntry): void {
    if (entry.kind === "user" && this.entries.includes(entry)) this.target = entry
  }

  addGroup(group: WorkerGroup): void {
    this.latestGroup = group
    this.entries.push({ kind: "note", text: "", group })
  }

  /** A sidebar selection is a view into one conversation, never another session. */
  returnToChat(): void {
    if (!this.inspectedGroup) return
    this.inspectedGroup.selected = undefined
    this.inspectedGroup.expanded = false
    this.inspectedGroup = undefined
    this.target = undefined
    this.top = null
  }

  showWorkers(group: WorkerGroup, worker?: ChatWorker): void {
    const entry = this.entries.find(e => e.kind === "note" && e.group === group)
    if (!entry || (worker && !group.jobs.includes(worker))) return
    const expanded = !!worker || !group.expanded
    this.returnToChat()
    group.expanded = expanded
    group.selected = worker
    this.inspectedGroup = worker ? group : undefined
    this.target = worker && this.entries.includes(worker.report) ? worker.report : entry
    this.top = null
  }

  /** The size last shown, for scrolling by keys. */
  private size: { width: number; height: number; spacious: boolean; options?: TranscriptOptions } = { width: 1, height: 1, spacious: false }
  /** Each entry's lines at the width last drawn, so a redraw wraps only
   * the entry that grew. */
  private wrapped = new WeakMap<AgentEntry, { text: string; width: number; lines: string[] }>()
  private messages = new WeakMap<AgentEntry, { text: string; width: number; textDiagrams: boolean; lines: TranscriptLine[] }>()
  /** How many times an entry was wrapped, for tests. */
  wraps = 0

  /** Starts showing a turn: the person's message and its context. */
  begin(turn: number, prompt: string, context: string | null, now: number, model?: string): void {
    this.returnToChat()
    this.entries.push({ kind: "user", text: prompt, context, sentAt: now > 0 ? now : undefined })
    this.target = undefined
    // Keep the last measurement while the CLI computes the next one.
    this.running = { turn, since: now, model }
    this.top = null
  }

  /** Adds an event of the running turn. Events of other turns are old. */
  apply(turn: number, event: AgentEvent): void {
    if (this.running?.turn !== turn) return
    const last = this.entries.at(-1)
    switch (event.type) {
      case "claudeInfo":
        if (typeof event.version === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(event.version)) this.claudeVersion = event.version
        if (typeof event.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}(?:\[1m\])?$/.test(event.model)) {
          this.reportedModel = { id: event.model, requested: this.running.model }
        }
        return
      case "text": {
        const text = clean(event.text)
        if (last?.kind === "agent") {
          last.text += text
          if (text.includes("}")) last.text = browserStatus(last.text)
        } else if (text.trim()) this.entries.push({ kind: "agent", text: browserStatus(text.replace(/^\n+/, "")) })
        return
      }
      case "subagent": {
        const group = this.latestGroup?.nativeTurn === turn ? this.latestGroup : new WorkerGroup(turn)
        const title = clean(event.label.slice(0, 180)).replace(/\s+/g, " ").trim()
        group.updateNative(event.id, title, event.status)
        if (group !== this.latestGroup && group.jobs.length) this.addGroup(group)
        return
      }
      case "image":
        return this.addPicture(event)
      case "usage":
        this.contextUsage = { used: event.used, limit: event.limit ?? undefined, turnOnly: event.turnOnly }
        return
      case "tool":
        this.entries.push({ kind: "tool", name: event.name, detail: clean(event.detail) })
        return
      case "error":
        this.entries.push({ kind: "error", text: clean(event.message) })
        return
      case "done":
        if (this.latestGroup?.nativeTurn === turn) {
          for (const job of this.latestGroup.jobs) {
            if (!job.done) job.state = event.stopped ? "stopped" : event.ok ? "unknown" : "failed"
          }
        }
        if (event.stopped) this.entries.push({ kind: "note", text: t("Stopped.") })
        this.running = null
        return
    }
  }

  addPicture(event: Extract<AgentEvent, { type: "image" }>): void {
    const source = toolPicture(event.data, event.mimeType)
    if (!source) return
    // Keep at most four recent screenshots within 10 MiB per live chat.
    let count = 1
    let size = source.bytes.length
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]!
      if (entry.kind !== "image") continue
      size += entry.source.bytes.length
      if (++count > 4 || size > 10 * 1024 * 1024) this.entries.splice(i, 1)
    }
    this.entries.push({ kind: "image", source })
  }

  /** Forgets the chat. */
  clear(): void {
    this.pullRequest.stop()
    this.entries = []
    this.latestGroup = undefined
    this.inspectedGroup = undefined
    this.questionRows.length = 0
    this.target = undefined
    this.currentQuestion = 0
    this.contextUsage = undefined
    this.claudeVersion = undefined
    this.reportedModel = undefined
    this.running = null
    this.top = null
  }

  /** Every line of the transcript at `width` cells. */
  lines(width: number, now: number, spacious = false, options?: TranscriptOptions, questions?: number[]): TranscriptLine[] {
    const w = Math.max(1, width)
    if (this.entries.length === 0) return this.hint(w)
    const out: TranscriptLine[] = []
    const add = (text: string, style: LineStyle) => out.push({ text, style })
    const preview = (source: ArtworkSource) => {
      if (!options?.preview?.(source)) return false
      for (let offset = 0; offset < THUMBNAIL_ROWS; offset++) {
        out.push({ text: "", style: "agent", thumbnail: { source, offset } })
      }
      return true
    }
    let needsMark = true
    const message = (entry: Extract<AgentEntry, { kind: "agent" | "user" }>) => {
      const lines = this.workspaceMessage(entry, w, !options?.preview)
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!
        const start = out.length
        if (line.diagram && preview(line.diagram.source)) {
          for (let i = start; i < out.length; i++) out[i]!.entry = entry
          if (needsMark) out[start]!.replyStart = true
          needsMark = false
          index += line.diagram.rows - 1
          for (const source of lines[index]!.previews ?? []) preview(source)
          continue
        }
        if (needsMark && entry.kind === "agent" && (line.text.trim() || line.previews?.length)) {
          line.replyStart = true
          needsMark = false
        } else if (line.replyStart) delete line.replyStart
        out.push(line)
        if (line.previews) for (const source of line.previews) preview(source)
      }
    }
    this.entries.forEach((entry, i) => {
      switch (entry.kind) {
        case "user":
          needsMark = true
          if (i > 0) add("", "agent")
          if (spacious && i > 0) add("", "agent")
          if (questions) {
            if (entry === this.target) this.currentQuestion = questions.length
            questions.push(out.length)
          }
          if (options?.workspace) {
            message(entry)
          } else {
            this.wrap(entry, spacious ? w : Math.max(1, w - 2)).forEach((line, j) => add(spacious ? line : `${j === 0 ? "›" : " "} ${line}`, "user"))
          }
          if (entry.context && options?.showContext !== false) add(fit(`  ↳ ${entry.context}`, w), "context")
          add("", "agent")
          if (spacious && options?.showAgentName !== false) add(this.provider, "working")
          return
        case "agent":
          if (spacious && this.entries[i - 1]?.kind === "tool") add("", "agent")
          if (options?.workspace) {
            message(entry)
          } else {
            for (const line of this.wrap(entry, w)) add(line, "agent")
          }
          return
        case "image":
          if (!preview(entry.source)) add(fit(t("Image preview unavailable."), w), "note")
          else if (needsMark && options?.workspace) {
            out[out.length - THUMBNAIL_ROWS]!.replyStart = true
            needsMark = false
          }
          return
        case "tool":
          if (spacious && this.entries[i - 1]?.kind === "agent") add("", "agent")
          if (spacious && !this.showTools) {
            if (this.entries[i - 1]?.kind === "tool") return
            let count = 1
            while (this.entries[i + count]?.kind === "tool") count++
            add(fit(`▸ ${t("Tasks")}  ${count}`, w), "tool")
            return
          }
          add(fit(`• ${entry.name} ${entry.detail}`.trimEnd(), w), "tool")
          return
        case "error":
          for (const line of this.wrap(entry, w)) add(line, "error")
          return
        case "note": {
          const group = entry.group
          if (!group) {
            add(entry.text, "note")
            return
          }
          const label = (group.expanded ? "▾ " : "▸ ") + group.title
          out.push({ text: fit(label, w), style: "tool", group })
          if (!group.expanded) return
          for (const job of group.jobs) {
            const status = "  " + job.symbol + " " + job.title + " · " + job.status
            out.push({ text: fit(status, w), style: job.state === "failed" ? "error" : "note", group, worker: job })
          }
          const selected = group.selected
          if (selected && !this.entries.includes(selected.report)) {
            if (selected.error) add(fit(selected.error, w), "error")
            if (selected.report.text) {
              if (options?.workspace) {
                const markParent = needsMark
                message(selected.report)
                needsMark = markParent
              } else for (const line of this.wrap(selected.report, w)) add(line, "agent")
            }
          }
          return
        }
      }
    })
    const pr = this.pullRequest.current
    if (pr) {
      const label = fit(pr.label, w)
      out.push({ text: label, style: "working", files: pr.url
        ? [{ start: 0, cells: Math.min(w, Bun.stringWidth(label)), file: { path: pr.url, external: true } }] : undefined })
    }
    if (this.running) add(t("Working… {0}s", Math.max(0, Math.floor((now - this.running.since) / 1000))), "working")
    return out
  }

  /** The entry's text in lines of `w` cells, wrapped again only when the
   * text or the width changed. */
  private wrap(entry: AgentEntry & { text: string }, w: number): string[] {
    const cached = this.wrapped.get(entry)
    if (cached && cached.text === entry.text && cached.width === w) return cached.lines
    this.wraps++
    const text = entry.kind === "agent" ? entry.text.replace(/\n+$/, "") : entry.text
    const lines = wrapText(text, w)
    this.wrapped.set(entry, { text: entry.text, width: w, lines })
    return lines
  }

  /** Retain only the last layout. Streaming invalidates the growing reply, never earlier messages. */
  private workspaceMessage(entry: Extract<AgentEntry, { kind: "agent" | "user" }>, w: number, textDiagrams: boolean): TranscriptLine[] {
    const cached = this.messages.get(entry)
    if (cached && cached.text === entry.text && cached.width === w && cached.textDiagrams === textDiagrams) return cached.lines
    this.wraps++
    let lines = entry.kind === "agent" ? chatMarkdown(entry, w, textDiagrams) : undefined
    if (!lines) {
      const source = entry.kind === "agent" ? entry.text.replace(/\n+$/, "") : entry.text
      const wraps = new Map<number, boolean>()
      lines = wrapText(source, w, (row, space) => wraps.set(row, space)).map((text, row) => ({
        text, style: entry.kind, entry, continued: wraps.has(row), spaceBefore: wraps.get(row),
      }))
      chatResources(entry, lines)
    }
    this.messages.set(entry, { text: entry.text, width: w, textDiagrams, lines })
    return lines
  }

  private hint(w: number): TranscriptLine[] {
    const about = t("Ask {0} to work in this workspace. It reads and edits files and runs commands here.", this.provider)
    const keys = t("Enter sends. Escape stops the agent. PageUp and PageDown scroll.")
    return [...wrap(about, w), "", ...wrap(keys, w)].map((text) => ({ text, style: "hint" }))
  }

  firstVisibleRow = 0

  transcript(): TranscriptLine[] {
    const { width, spacious, options } = this.size
    return this.lines(width, Date.now(), spacious, options)
  }

  /** The lines that fit in `height` rows: the last ones, unless scrolled up. */
  visible(width: number, height: number, now: number, spacious = false, options?: TranscriptOptions): TranscriptLine[] {
    this.size = { width, height, spacious, options }
    const questions = this.questionRows
    questions.length = 0
    const lines = this.lines(width, now, spacious, options, questions)
    const bottom = Math.max(0, lines.length - height)
    if (this.target?.kind === "user") this.top = questions[this.currentQuestion] ?? null
    else if (this.target) {
      const target = this.target
      const row = lines.findIndex(line => line.entry === target || (target.kind === "note" && line.group === target.group))
      this.top = row >= 0 ? row : null
    }
    if (this.top !== null && this.top >= bottom) this.top = null
    this.firstVisibleRow = this.top ?? bottom
    if (!this.target) {
      this.currentQuestion = this.top === null ? Math.max(0, questions.length - 1)
        : Math.max(0, questions.findLastIndex(row => row <= this.firstVisibleRow))
    }
    return lines.slice(this.firstVisibleRow, this.firstVisibleRow + height)
  }

  /** Scrolls by `delta` lines; reaching the bottom follows it again. */
  scroll(delta: number): void {
    this.target = undefined
    const { height } = this.size
    const bottom = Math.max(0, this.transcript().length - height)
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

export const STYLE_COLORS: Record<LineStyle, keyof typeof theme> = {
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
  queue?: () => void
  answer?: () => void
}

export class AgentsView extends Renderable {
  hasFocus = false

  constructor(
    ctx: RenderContext,
    public model: AgentsModel & { queue?: { label: string }; question?: { question: string } },
    events: AgentsEvents,
  ) {
    super(ctx, { width: 28, height: "100%", visible: false })
    this.onMouseDown = (e) => {
      if (e.button !== 0) return
      events.focus()
      if (e.y !== this.y + this.height - 2 || this.height < 3) return
      if (this.model.question) events.answer?.()
      else if (this.model.queue?.label) events.queue?.()
    }
    this.onMouseScroll = (e) => {
      const direction = e.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      this.model.scroll(direction === "up" ? -3 : 3)
      this.requestRender()
    }
  }

  protected override renderSelf(buf: OptimizedBuffer): void {
    const bg = color(theme.panel)
    const w = this.width - 1
    fill(buf, this.x, this.y, this.width, this.height, bg)
    fill(buf, this.x + w, this.y, 1, this.height, color(theme.border))
    text(buf, this.x + 1, this.y, upper(t("Agents")), w - 1, color(theme.fg), bg, true)
    const action = this.height < 3 ? "" : this.model.question ? t("Choose an answer") + " ▾" : this.model.queue?.label
    const rows = Math.max(0, this.height - 2 - (action ? 1 : 0))
    this.model.visible(w - 2, rows, Date.now()).forEach((line, i) => {
      text(buf, this.x + 1, this.y + 1 + i, line.text, w - 2, color(theme[STYLE_COLORS[line.style]]), bg)
    })
    if (action) text(buf, this.x + 1, this.y + this.height - 2, action, w - 2, color(theme.accent), bg, true)
    this.drawInput(buf, w)
  }

  private drawInput(buf: OptimizedBuffer, w: number): void {
    const y = this.y + this.height - 1
    const fieldBg = color(this.hasFocus ? theme.inputFocused : theme.input)
    fill(buf, this.x + 1, y, w - 2, 1, fieldBg)
    const view = this.model.input.view(w - 3)
    if (view.text) buf.drawText(view.text, this.x + 1, y, color(theme.bright), fieldBg)
    else text(buf, this.x + 1, y, t("Ask {0}", this.model.provider), w - 2, color(theme.faint), fieldBg)
    if (this.hasFocus) this._ctx.setCursorPosition(this.x + 1 + view.cursor + 1, y + 1, true)
  }
}
