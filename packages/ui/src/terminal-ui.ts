// The terminals' side of the workbench: creates and closes them on the
// server, sends them keys, pastes and wheel steps, and applies their screens.

import type { TerminalCreateParams, TerminalExitParams } from "@vstui/protocol"
import { PANEL_HEIGHT } from "./panel"
import type { KeyInput } from "./keymap"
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

/** What to start instead of the shell, for tasks. */
export type CommandSpec = Pick<TerminalCreateParams, "command" | "name" | "cwd" | "env">

export class TerminalUi {
  readonly model = new TerminalModel()
  readonly content: TerminalContent
  /** The size of the content area; a guess until the panel is drawn. */
  private size = { cols: 80, rows: PANEL_HEIGHT - 1 }
  /** Who waits for a terminal's program to end. */
  private waiting = new Map<number, ((code: number | null) => void)[]>()
  /** The exit codes of the programs that ended; none when killed or ended
   * by a signal. */
  private ended = new Map<number, number | null>()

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
    rpc.on("terminal/exit", (params) => host.run(async () => this.onExit(params)))
  }

  /** Sets the size new terminals get, before the panel is drawn. */
  guessWidth(cols: number): void {
    if (this.content.size().cols === 0) this.size.cols = Math.max(10, cols)
  }

  /** Starts a shell, or a command, and makes it the active terminal. */
  async create(command: CommandSpec = {}): Promise<TerminalEntry> {
    const { id, name } = await this.rpc.call("terminal/create", { ...this.size, ...command })
    return this.model.add(id, name, command.command !== undefined)
  }

  /** Resolves with the exit code when the terminal's program ends, or
   * ended already; with none when it is killed. */
  exited(id: number): Promise<number | null> {
    const code = this.ended.get(id)
    if (code !== undefined) return Promise.resolve(code)
    if (!this.model.find(id)) return Promise.resolve(null)
    return new Promise((resolve) => this.waiting.set(id, [...(this.waiting.get(id) ?? []), resolve]))
  }

  /** Closes the active terminal and its program. */
  async kill(): Promise<void> {
    const entry = this.model.current()
    if (!entry) return
    this.model.remove(entry.id)
    this.end(entry.id, null)
    if (this.model.list.length === 0) this.host.empty()
    await this.rpc.call("terminal/kill", { id: entry.id }).catch(() => {})
  }

  /** Notes how a terminal's program ended, once, and tells who waits. */
  private end(id: number, code: number | null): void {
    if (this.ended.has(id)) return
    this.ended.set(id, code)
    for (const resolve of this.waiting.get(id) ?? []) resolve(code)
    this.waiting.delete(id)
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

  async paste(text: string): Promise<void> {
    const entry = this.model.current()
    if (entry && !entry.exited) await this.input(entry, encodePaste(text, entry.screen.modes))
  }

  /** A wheel step on a cell of the active terminal. */
  async wheel(direction: number, row: number, col: number): Promise<void> {
    const entry = this.model.current()
    if (!entry) return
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
    if (cols < 1 || rows < 1) return
    this.size = { cols, rows }
    for (const entry of this.model.list) {
      if (!sized(entry, cols, rows)) await this.rpc.call("terminal/resize", { id: entry.id, cols, rows }).catch(() => {})
    }
  }

  /** A shell's terminal closes with it; a task's stays until a key. */
  private onExit(params: TerminalExitParams): void {
    this.end(params.id, params.code)
    const entry = this.model.find(params.id)
    if (!entry) return
    if (entry.command) {
      entry.exited = true
      return
    }
    this.model.remove(entry.id)
    if (this.model.list.length === 0) this.host.empty()
    if (params.code !== 0 && params.code !== null) {
      this.host.flash(`The terminal process "${entry.name}" terminated with exit code: ${params.code}.`, true)
    }
  }
}

function sized(entry: TerminalEntry, cols: number, rows: number): boolean {
  return entry.screen.cols === cols && entry.screen.lines.length === rows
}
