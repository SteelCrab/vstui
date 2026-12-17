// The terminals' side of the workbench: creates and closes them on the
// server, sends them keys, pastes and wheel steps, and applies their screens.

import type { TerminalExitParams } from "@vstui/protocol"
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
  /** The last terminal closed. */
  empty: () => void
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
  /** Who waits for a terminal's program to end. */
  private waiting = new Map<number, ((code: number | null) => void)[]>()
  /** Who gets a terminal's output. */
  private taps = new Map<number, (data: string) => void>()
  /** Output that came before its terminal's tap was set: the server may
   * send it right after the reply that creates the terminal. */
  private early = new Map<number, string[]>()
  /** Creations with a tap that wait for their reply. */
  private tapping = 0
  /** The server or the window is gone: nothing more runs. */
  private gone = false

  constructor(
    private readonly rpc: RpcClient,
    private readonly host: TerminalHost,
  ) {
    this.content = new TerminalContent(this.model, { resize: (cols, rows) => host.run(() => this.resize(cols, rows)) })
    rpc.on("terminal/screen", (params) =>
      host.run(async () => {
        this.model.find(params.id)?.screen.apply(params)
      }),
    )
    // Not queued: output comes in order, and before the queued exit.
    rpc.on("terminal/output", (params) => {
      const tap = this.taps.get(params.id)
      if (tap) tap(params.data)
      else if (this.tapping > 0) this.early.set(params.id, [...(this.early.get(params.id) ?? []), params.data])
    })
    rpc.on("terminal/exit", (params) => host.run(async () => this.onExit(params)))
    rpc.onClose(() => this.dispose())
  }

  /** Sets the size new terminals get, before the panel is drawn. */
  guessWidth(cols: number): void {
    if (this.content.size().cols === 0) this.size.cols = Math.max(10, cols)
  }

  /** Starts a shell, or a command; it becomes the active terminal unless
   * `activate` is false. */
  async create(spec: CreateSpec = {}): Promise<TerminalEntry> {
    const { onOutput, activate, replace, ...params } = spec
    if (onOutput) this.tapping++
    let created: { id: number; name: string }
    try {
      created = await this.rpc.call("terminal/create", { ...this.size, ...params, tap: onOutput !== undefined })
    } finally {
      if (onOutput && --this.tapping === 0) this.early.clear()
    }
    const { id, name } = created
    if (onOutput) {
      for (const data of this.early.get(id) ?? []) onOutput(data)
      this.early.delete(id)
      this.taps.set(id, onOutput)
    }
    if (replace !== undefined) await this.close(replace, false)
    return this.model.add(id, name, spec.command !== undefined, activate ?? true, replace)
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
    if (leave) this.model.remove(id)
    this.end(entry, null)
    this.taps.delete(id)
    if (this.model.list.length === 0) this.host.empty()
    await this.rpc.call("terminal/kill", { id }).catch(() => {})
  }

  /** The server or the window is gone: every terminal ends with no code. */
  dispose(): void {
    this.gone = true
    for (const entry of this.model.list) this.end(entry, null)
    this.taps.clear()
    this.early.clear()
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
    if (entry) await this.rpc.call("terminal/clear", { id: entry.id })
  }

  /** Renames the active terminal; an empty name gives back its own. */
  rename(name: string): void {
    const entry = this.model.current()
    if (entry) entry.name = name.trim() || entry.ownName
  }

  /** Activates a terminal by its id. */
  select(id: number): void {
    const index = this.model.list.findIndex((t) => t.id === id)
    if (index >= 0) this.model.active = index
  }

  /** A key for the active terminal. After a task's command ended, any key
   * closes its terminal. */
  async key(k: KeyInput): Promise<void> {
    const entry = this.model.current()
    if (!entry) return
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
    if (!entry || this.gone) return
    const step = encodeWheel(direction, row, col, entry.screen.modes)
    if ("scroll" in step) await this.rpc.call("terminal/scroll", { id: entry.id, lines: step.scroll })
    else if (!entry.exited && step.input) await this.input(entry, step.input)
  }

  private async input(entry: TerminalEntry, data: string): Promise<void> {
    await this.rpc.call("terminal/input", { id: entry.id, data }).catch(() => {})
  }

  /** Every terminal takes the content area's size, as VS Code resizes them
   * all with the panel. */
  private async resize(cols: number, rows: number): Promise<void> {
    if (cols < 1 || rows < 1 || this.gone) return
    this.size = { cols, rows }
    for (const entry of this.model.list) {
      if (!sized(entry, cols, rows)) await this.rpc.call("terminal/resize", { id: entry.id, cols, rows }).catch(() => {})
    }
  }

  /** A shell's terminal closes with it; a task's stays until a key. */
  private onExit(params: TerminalExitParams): void {
    const entry = this.model.find(params.id)
    if (!entry) return
    this.end(entry, params.code)
    this.taps.delete(entry.id)
    if (entry.command) return
    this.model.remove(entry.id)
    if (this.model.list.length === 0) this.host.empty()
    if (params.code !== 0 && params.code !== null) {
      this.host.flash(t('The terminal process "{0}" terminated with exit code: {1}.', entry.name, params.code), true)
    }
  }
}

function sized(entry: TerminalEntry, cols: number, rows: number): boolean {
  return entry.screen.cols === cols && entry.screen.lines.length === rows
}
