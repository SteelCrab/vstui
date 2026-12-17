import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { END_SIGNALS, exitCode, RENDERER_EXIT_SIGNALS, watchHangup, type Hangup } from "../src/hangup"

/** Fake signal source, stdin and stdout; `ends` gets every call of the handler. */
function setup() {
  const signals = new EventEmitter()
  const stdin = new EventEmitter()
  const stdout = new EventEmitter()
  const ends: Hangup[] = []
  const stop = watchHangup({ signals, stdin, stdout }, (h) => ends.push(h))
  return { signals, stdin, stdout, ends, stop }
}

const ioError = (code: string) => Object.assign(new Error(code), { code })

describe("watchHangup", () => {
  test("SIGHUP: the terminal hung up", () => {
    const { signals, ends } = setup()
    signals.emit("SIGHUP")
    expect(ends).toEqual([{ kind: "signal", signal: "SIGHUP", terminalGone: true }])
  })

  test("SIGTERM: asked to end; the terminal may still be there", () => {
    const { signals, ends } = setup()
    signals.emit("SIGTERM")
    expect(ends).toEqual([{ kind: "signal", signal: "SIGTERM", terminalGone: false }])
  })

  test("stdin ends, closes or fails: the terminal is gone", () => {
    for (const [event, arg] of [["end"], ["close"], ["error", ioError("EIO")]] as const) {
      const { stdin, ends } = setup()
      stdin.emit(event, arg)
      expect(ends).toEqual([{ kind: "terminal", terminalGone: true }])
    }
  })

  test("a write to stdout fails with EIO or EPIPE: the terminal is gone", () => {
    for (const code of ["EIO", "EPIPE"]) {
      const { stdout, ends } = setup()
      stdout.emit("error", ioError(code))
      expect(ends).toEqual([{ kind: "terminal", terminalGone: true }])
    }
  })

  test("another stdout error is no hangup", () => {
    const { stdout, ends } = setup()
    stdout.emit("error", ioError("EAGAIN"))
    expect(ends).toEqual([])
  })

  test("only the first sign counts", () => {
    const { signals, stdin, ends } = setup()
    signals.emit("SIGTERM")
    stdin.emit("end")
    signals.emit("SIGHUP")
    expect(ends).toHaveLength(1)
  })

  test("stop removes every listener", () => {
    const { signals, stdin, stdout, ends, stop } = setup()
    stop()
    for (const s of END_SIGNALS) expect(signals.listenerCount(s)).toBe(0)
    for (const e of ["end", "close", "error"]) expect(stdin.listenerCount(e)).toBe(0)
    expect(stdout.listenerCount("error")).toBe(0)
    expect(ends).toEqual([])
  })

  test("the renderer keeps SIGINT and its other signals, but not the ones that end the UI, nor SIGPIPE", () => {
    expect(RENDERER_EXIT_SIGNALS).toContain("SIGINT")
    for (const s of [...END_SIGNALS, "SIGPIPE"]) expect(RENDERER_EXIT_SIGNALS).not.toContain(s as NodeJS.Signals)
  })

  test("exit codes: 128 + the signal number, as a shell reports them", () => {
    expect(exitCode({ kind: "signal", signal: "SIGHUP", terminalGone: true })).toBe(129)
    expect(exitCode({ kind: "signal", signal: "SIGTERM", terminalGone: false })).toBe(143)
    expect(exitCode({ kind: "terminal", terminalGone: true })).toBe(129)
  })
})
