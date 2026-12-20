// The terminals' side of the workbench: creates and closes them on the
// server, sends them keys, pastes and wheel steps, and applies their screens.

import { PANEL_HEIGHT } from "./panel"
import type { KeyInput } from "./keymap"
import { t } from "./l10n"
import type { RpcClient } from "./rpc"
import { TerminalContent, TerminalModel, type TerminalEntry } from "./terminal"
import { encodeKey, encodePaste, encodeWheel } from "./terminal-keys"

export type TerminalHost = {
  /** Runs a task in the workbench's queue. */
  run: (task: () => Promise<void>) => void
  flash: (text: string, error: boolean) => void
  /** A shell exited or a terminal was explicitly closed. */
  removed: (id: number) => void
}

/** What a new terminal runs: the shell, or a command (a task). */
export type CreateSpec = {
  command?: string[]
  name?: string
  cwd?: string
  /** Over `terminal.integrated.env`; null removes a variable. */
  env?: Record<string, string | null>
  /** Gets all the program's output, in order, before its exit. */
  onOutput?: (data: string) => void
  /** Makes it the active terminal; the default. */
  activate?: boolean
  /** A terminal whose place in the list it takes; that one is closed. */
  replace?: number
}

export class TerminalUi {
  readonly model = new TerminalModel()
  readonly content: TerminalContent
  /** The size of the content area; a guess until the panel is drawn. */
  private size = { cols: 80, rows: PANEL_HEIGHT - 1 }
  /** A released split needs a panel resize even when its last screen update is still in flight. */
  private readonly paneSizes = new WeakMap<TerminalEntry, { cols: number; rows: number } | null>()
  /** Who waits for a terminal's program to end. */
  private waiting = new Map<number, ((code: number | null) => void)[]>()
  /** Who gets a terminal's output. */
  private taps = new Map<number, (data: string) => void>()
  /** The server or the window is gone: nothing more runs. */
  private gone = false

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: TerminalHost,
  ) {
    this.content = new TerminalContent(this.model, { resize: (cols, rows) => host.run(() => this.resize(cols, rows)) })
    rpc.on("terminal/screen", (params) =>
      host.run(async () => this.deliver(params.id, (entry) => entry.screen.apply(params))),
    )
    // Not queued: output comes in order, and before the queued exit.
    rpc.on("terminal/output", ({ id, data }) => this.deliver(id, () => this.taps.get(id)?.(data)))
    rpc.on("terminal/exit", ({ id, code }) => host.run(async () => this.deliver(id, (entry) => this.onExit(entry, code))))
    rpc.onClose(() => this.dispose())
  }

  /** Notifications in the same read as a create reply can arrive before
   * its promise resumes. Retry once after that continuation registers the id. */
  private deliver(id: number, apply: (entry: TerminalEntry) => void): void {
    const entry = this.model.find(id)
    if (entry) return apply(entry)
    queueMicrotask(() => {
      const created = this.model.find(id)
      if (created) apply(created)
    })
  }

  /** Sets the size new terminals get, before the panel is drawn. */
  guessWidth(cols: number): void {
    if (this.content.size().cols === 0) this.size.cols = Math.max(10, cols)
  }

  /** Starts a shell, or a command; it becomes the active terminal unless
   * `activate` is false. */
  async create(spec: CreateSpec = {}): Promise<TerminalEntry> {
    const { onOutput, activate, replace, ...params } = spec
    const { id, name } = await this.rpc.call("terminal/create", { ...this.size, ...params, tap: onOutput !== undefined })
    if (onOutput) this.taps.set(id, onOutput)
    // Register the new id before waiting for the old terminal's kill reply.
    const closing = replace === undefined ? undefined : this.close(replace, false)
    const entry = this.model.add(id, name, spec.command !== undefined, activate ?? true, replace)
    if (closing) await closing
    return entry
  }

  /** Resolves with the exit code when the terminal's program ends, at once
   * when it ended already; with none when it is killed, or unknown. */
  exited(id: number): Promise<number | null> {
    const entry = this.model.find(id)
    if (!entry) return Promise.resolve(null)
    if (entry.exited) return Promise.resolve(entry.code)
    return new Promise((resolve) => this.waiting.set(id, [...(this.waiting.get(id) ?? []), resolve]))
  }

  /** Closes the active terminal and its program. */
  async kill(): Promise<void> {
    const entry = this.model.current()
    if (entry) await this.close(entry.id)
  }

  /** Closes a terminal and its program; who waits for it gets no code.
   * Without `leave`, it stays in the list for a terminal to replace. */
  async close(id: number, leave = true): Promise<void> {
    const entry = this.model.find(id)
    if (!entry) return
    this.end(entry, null)
    this.taps.delete(id)
    if (leave) this.remove(id)
    await this.rpc.call("terminal/kill", { id }).catch(() => {})
  }

  /** The server or the window is gone: every terminal ends with no code. */
  dispose(): void {
    this.gone = true
    for (const entry of this.model.list) this.end(entry, null)
    this.taps.clear()
  }

  /** Notes how a terminal's program ended, once, and tells who waits. */
  private end(entry: TerminalEntry, code: number | null): void {
    if (!entry.exited) {
      entry.exited = true
      entry.code = code
    }
    for (const resolve of this.waiting.get(entry.id) ?? []) resolve(entry.code)
    this.waiting.delete(entry.id)
  }

  async clear(): Promise<void> {
    const entry = this.model.current()
    if (!entry) return
    entry.screen.selection = undefined
    await this.rpc.call("terminal/clear", { id: entry.id })
  }

  /** Renames the given terminal or the active one; an empty name gives back its own. */
  rename(name: string, id?: number): void {
    const entry = id === undefined ? this.model.current() : this.model.find(id)
    if (entry) entry.name = name.trim() || entry.ownName
  }

  /** Activates a terminal by its id. */
  select(id: number): void {
    this.model.select(id)
  }

  takeSelection(): string | undefined {
    return this.model.current()?.screen.takeSelection()
  }

  /** A key for the active terminal. After a task's command ended, any key
   * closes its terminal. */
  async key(k: KeyInput): Promise<void> {
    const entry = this.model.current()
    if (!entry) return
    if (k.name === "escape" && entry.screen.selection) {
      entry.screen.selection = undefined
      return
    }
    if (entry.exited) return this.kill()
    const data = encodeKey(k, entry.screen.modes)
    if (data !== null) await this.input(entry, data)
  }

  /** Text as it is, such as `sendSequence` gives: no paste brackets. */
  async send(text: string): Promise<void> {
    const entry = this.model.current()
    if (entry && !entry.exited) await this.input(entry, text)
  }

  async paste(text: string): Promise<void> {
    const entry = this.model.current()
    if (entry && !entry.exited) await this.input(entry, encodePaste(text, entry.screen.modes))
  }

  /** A wheel step on a cell of the active terminal. */
  async wheel(direction: number, row: number, col: number): Promise<void> {
    const entry = this.model.current()
    if (entry) await this.scroll(entry, direction, row, col)
  }

  /** Scroll the session under the pointer without taking keyboard focus. */
  wheelPane(entry: TerminalEntry, direction: number, row: number, col: number): void {
    this.host.run(() => this.scroll(entry, direction, row, col))
  }

  private async scroll(entry: TerminalEntry, direction: number, row: number, col: number): Promise<void> {
    if (this.gone || this.model.find(entry.id) !== entry) return
    entry.screen.selection = undefined
    const step = encodeWheel(direction, row, col, entry.screen.modes)
    if ("scroll" in step) await this.rpc.call("terminal/scroll", { id: entry.id, lines: step.scroll })
    else if (!entry.exited && step.input) await this.input(entry, step.input)
  }

  private async input(entry: TerminalEntry, data: string): Promise<void> {
    entry.screen.selection = undefined
    await this.rpc.call("terminal/input", { id: entry.id, data }).catch(() => {})
  }

  /** Coalesce intermediate layouts before issuing a resize for this session alone. */
  resizePane(entry: TerminalEntry, cols: number, rows: number): void {
    if (cols < 1 || rows < 1 || this.gone || entry.exited) return
    const previous = this.paneSizes.get(entry)
    if (previous?.cols === cols && previous.rows === rows) return
    const size = { cols, rows }
    this.paneSizes.set(entry, size)
    queueMicrotask(() => this.host.run(async () => {
      if (this.gone || entry.exited || this.paneSizes.get(entry) !== size || this.model.find(entry.id) !== entry) return
      await this.rpc.call("terminal/resize", { id: entry.id, cols, rows }).catch(() => {})
    }))
  }

  releasePane(entry: TerminalEntry): void {
    if (!this.paneSizes.get(entry)) return
    this.paneSizes.set(entry, null)
    this.content.invalidateSize()
  }

  /** Sessions in splits keep their own sizes while the panel changes. */
  private async resize(cols: number, rows: number): Promise<void> {
    if (cols < 1 || rows < 1 || this.gone) return
    this.size = { cols, rows }
    for (const entry of this.model.list) {
      const pane = this.paneSizes.get(entry)
      if (pane) continue
      if (pane === null) this.paneSizes.delete(entry)
      else if (sized(entry, cols, rows)) continue
      await this.rpc.call("terminal/resize", { id: entry.id, cols, rows }).catch(() => {})
    }
  }

  /** A shell's terminal closes with it; a task's stays until a key. */
  private onExit(entry: TerminalEntry, code: number | null): void {
    this.end(entry, code)
    this.taps.delete(entry.id)
    if (entry.command) return
    this.remove(entry.id)
    if (code !== 0 && code !== null) {
      this.host.flash(t('The terminal process "{0}" terminated with exit code: {1}.', entry.name, code), true)
    }
  }

  private remove(id: number): void {
    this.model.remove(id)
    this.host.removed(id)
  }
}

function sized(entry: TerminalEntry, cols: number, rows: number): boolean {
  return entry.screen.cols === cols && entry.screen.lines.length === rows
}
