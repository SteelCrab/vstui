// The Command Palette's "recently used" commands, VS Code's command history.
// The server of this machine (the helper, in the app) keeps them in its user
// settings folder, with the limit of its user settings,
// `workbench.commandPalette.history`: a remote window uses this machine's
// list and limit, never the remote host's.

import type { RpcClient } from "./rpc"

/** `workbench.commandPalette.history`'s default: the limit until the server gives one. */
const DEFAULT_LIMIT = 50

export class CommandHistory {
  /** Command ids, most recent first. */
  commands: readonly string[] = []
  /** The limit the server last gave; 0: the history is off. */
  limit = DEFAULT_LIMIT
  /** The window's `workbench.commandPalette.history` last seen; null before the first. */
  private seen: string | null = null

  constructor(private readonly local: RpcClient) {}

  /** Reads the list at the start and when the window's
   * `workbench.commandPalette.history` changes: in a local window that is
   * this machine's value, and the server cuts the list to a lower one. */
  async settingChanged(value: unknown): Promise<void> {
    const text = JSON.stringify(value ?? null)
    if (text === this.seen) return
    this.seen = text
    await this.update(this.local.call("commandHistory/get", {}), () => this.commands)
  }

  /** Puts `command` first; the server keeps nothing while the history is
   * off. Without a user settings folder this window remembers it. */
  async add(command: string): Promise<void> {
    const kept = () => (this.limit === 0 ? [] : [command, ...this.commands.filter((id) => id !== command)].slice(0, this.limit))
    await this.update(this.local.call("commandHistory/add", { command }), kept)
  }

  /** Clear Command History. */
  async clear(): Promise<void> {
    await this.update(this.local.call("commandHistory/clear", {}), () => [])
  }

  /** The server's answer, else `fallback` (the server failed: this window's list). */
  private async update(answer: Promise<{ commands: string[]; limit: number }>, fallback: () => readonly string[]): Promise<void> {
    try {
      const history = await answer
      this.commands = history.commands
      this.limit = history.limit
    } catch {
      this.commands = fallback()
    }
  }
}
