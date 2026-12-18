// Folding ranges of providers (language servers, extensions, Markdown's
// own) for the active editor, given to the server, which folds by them and
// else by indentation. Asked a moment after the text changes, outside the
// queue of input: the keys never wait for them.

import type { BufferState, FoldingRangeItem } from "@vstui/protocol"

type Given = { version: number; key: string; provided: boolean }

export class FoldingRangeSource {
  /** By buffer: the version and `key` whose ranges the server has, and
   * whether they came from providers. */
  private readonly given = new Map<number, Given>()
  /** The question out now. */
  private asking: { bufferId: number; version: number; key: string } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The buffer, version and key the timer will ask for. */
  private pending = ""
  private key = ""
  private disposed = false

  constructor(
    private readonly ask: (tab: BufferState) => Promise<FoldingRangeItem[] | null>,
    private readonly current: () => BufferState | null,
    /** Gives the server the ranges of a version; null: by indentation. */
    private readonly apply: (tab: BufferState, ranges: FoldingRangeItem[] | null) => Promise<void>,
    private readonly delay = 250,
  ) {}

  /** The active editor now, after any change. `key` is what else the
   * ranges come from (running language servers, extensions, settings);
   * `asking` is false when providers are not used. Ranges are asked once
   * the text stopped changing for `delay` ms; each change waits again, as
   * VS Code's delayer does. Meanwhile the server moves the last ranges
   * with the edits. */
  follow(tab: BufferState | null, key: string, asking: boolean): void {
    this.key = key
    if (!tab || !asking) return
    const given = this.given.get(tab.bufferId)
    if (given && given.version === tab.version && given.key === key) return
    const out = this.asking
    if (out && out.bufferId === tab.bufferId && out.version === tab.version && out.key === key) return
    const target = `${tab.bufferId}:${tab.version}:${key}`
    if (this.timer && this.pending === target) return
    if (this.timer) clearTimeout(this.timer)
    this.pending = target
    const wait = given ? this.delay : 0
    this.timer = setTimeout(() => {
      this.timer = null
      void this.update()
    }, wait)
  }

  private async update(): Promise<void> {
    const tab = this.current()
    if (!tab || this.disposed) return
    const key = this.key
    this.asking = { bufferId: tab.bufferId, version: tab.version, key }
    const ranges = await this.ask(tab).catch(() => null)
    this.asking = null
    if (this.disposed) return
    const now = this.current()
    // Edited meanwhile: the next question is for the new text.
    if (now?.bufferId !== tab.bufferId || now.version !== tab.version) return this.follow(now, this.key, true)
    const before = this.given.get(tab.bufferId)
    // No answer, as from a request that ran out of time or gave way to a
    // newer one, while the same providers gave ranges before: those stay,
    // and the server moves them with the edits.
    const kept = ranges === null && before?.provided === true && before.key === key
    this.given.set(tab.bufferId, { version: tab.version, key, provided: ranges !== null || kept })
    // Indentation folds already where no provider ever gave ranges.
    if (kept || (ranges === null && !before?.provided)) return
    await this.apply(tab, ranges)
  }

  /** A tab closed. */
  forget(bufferId: number): void {
    this.given.delete(bufferId)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
