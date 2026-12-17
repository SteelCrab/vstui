// When the UI must end without being asked, like any terminal program: on
// SIGHUP or SIGTERM, or when its terminal is gone (stdin ends or fails, a
// write to stdout fails with EIO or EPIPE).

import type { EventEmitter } from "node:events"
import { constants } from "node:os"

/** Why the UI ends. `terminalGone`: nothing can be drawn any more, so the
 * screen is not restored. */
export type Hangup =
  | { kind: "signal"; signal: (typeof END_SIGNALS)[number]; terminalGone: boolean }
  | { kind: "terminal"; terminalGone: true }

/** The signals that end the UI. The renderer must not take them: its
 * handler only takes the screen down, and the process, its servers and
 * their shells go on running. */
export const END_SIGNALS = ["SIGHUP", "SIGTERM"] as const

/** The renderer's default exit signals, less `END_SIGNALS` and SIGPIPE (bun
 * ignores it: a write to a closed pipe fails with EPIPE instead). SIGINT
 * stays with the renderer: in raw mode Ctrl+C is a key, not a signal. */
export const RENDERER_EXIT_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGQUIT", "SIGABRT", "SIGBREAK", "SIGBUS"]

/** Write errors of a terminal that is gone. */
const GONE_ERRORS = new Set(["EIO", "EPIPE"])

type Emitter = Pick<EventEmitter, "on" | "off">
type Listener = (...args: any[]) => void

export type HangupSources = {
  /** Where signals arrive: `process`. */
  signals: Emitter
  stdin: Emitter
  stdout: Emitter
}

/** Calls `end` once, at the first sign that the UI must end. Returns a
 * function that stops watching. */
export function watchHangup(sources: HangupSources, end: (hangup: Hangup) => void): () => void {
  const listeners: [Emitter, string, Listener][] = []
  const stop = () => {
    for (const [source, event, listener] of listeners.splice(0)) source.off(event, listener)
  }
  const once = (hangup: Hangup) => {
    stop()
    end(hangup)
  }
  const listen = (source: Emitter, event: string, listener: Listener) => {
    source.on(event, listener)
    listeners.push([source, event, listener])
  }
  for (const signal of END_SIGNALS) listen(sources.signals, signal, () => once({ kind: "signal", signal, terminalGone: signal === "SIGHUP" }))
  for (const event of ["end", "close", "error"]) listen(sources.stdin, event, () => once({ kind: "terminal", terminalGone: true }))
  listen(sources.stdout, "error", (error: { code?: string }) => {
    if (GONE_ERRORS.has(error?.code ?? "")) once({ kind: "terminal", terminalGone: true })
  })
  return stop
}

/** The exit code, as a shell reports a process a signal ended: 128 + its
 * number. A terminal that is gone counts as a hangup. */
export function exitCode(hangup: Hangup): number {
  return 128 + constants.signals[hangup.kind === "signal" ? hangup.signal : "SIGHUP"]
}
