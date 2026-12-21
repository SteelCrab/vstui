// The connection to a remote session, which comes back after the network
// drops, as VS Code's Remote-SSH does. ssh runs `vstui-server --attach`,
// which joins its stdin and stdout to the session's daemon on the host. The
// daemon keeps the agents, terminals and open files while no one is
// connected, and numbers its lines: when ssh ends without a `shutdown`, the
// link starts ssh again and resumes after the last line it read, so the
// window misses nothing that happened meanwhile.

import { randomBytes } from "node:crypto"
import { appendFileSync, closeSync, openSync } from "node:fs"
import { homedir } from "node:os"
import { basename } from "node:path"
import { t } from "./l10n"
import { killGroup, RpcClient, type ServerProcess } from "./rpc"

/** What the link is doing, for the window to show. */
export type LinkState =
  | { kind: "connected" }
  /** `retryAt` is when the next try starts; null while one is under way. */
  | { kind: "reconnecting"; attempt: number; retryAt: number | null }
  | { kind: "closed" }

/** The first line from the host: whether ssh reached the session. */
export type Hello =
  | { attach: "ok" }
  /** An older server: no session to come back to. */
  | { attach: "none" }
  /** The session ended (shutdown, grace time over) or lost lines. */
  | { attach: "gone" }
  | { attach: "error"; message: string }

/** How an attempt to reach the session ended. */
export type Attempt = { hello: Hello } | { exit: number }

export type From = "new" | "plain" | number

export type LinkOptions = {
  /** The host, for messages. */
  host: string
  /** The ssh command line that runs `--attach` from `from`: "new" for a new
   * session, else the number of lines read. "plain" runs the server without
   * a session, as before `--attach`. */
  argv: (token: string, from: From) => string[]
  /** Gets ssh's stderr; every attempt appends to it. */
  logPath: string
  /** How long reconnecting goes on before the link gives up. The daemon
   * waits as long. */
  giveUpMs?: number
  /** Waits between attempts, in milliseconds; the last repeats. */
  delaysMs?: number[]
}

/** How long `stop` waits for an answer to `shutdown`, then for the exit
 * before it kills ssh. */
const STOP_MS = 3000
/** How long an attempt waits for the host's first line. ssh's own
 * ConnectTimeout covers the connection itself. */
const HELLO_MS = 60_000
/** The daemon's grace time: 3 hours, as VS Code's server. */
const GIVE_UP_MS = 3 * 60 * 60 * 1000
const DELAYS_MS = [0, 1000, 2000, 4000, 8000, 15_000, 30_000]

type Proc = ReturnType<typeof spawnSsh>

function spawnSsh(argv: string[], logPath: string) {
  const log = openSync(logPath, "a")
  try {
    return Bun.spawn(argv, {
      cwd: homedir(),
      env: { ...process.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: log,
      // Its own process group: a stop reaches ssh and what it started.
      detached: true,
    })
  } finally {
    closeSync(log)
  }
}

function parseHello(line: string): Hello | null {
  try {
    const value = JSON.parse(line) as Hello
    return typeof value?.attach === "string" ? value : null
  } catch {
    return null
  }
}

export class RemoteLink implements ServerProcess {
  readonly client: RpcClient
  /** Resolves once the link is closed for good: stopped, killed, or not
   * reconnected. */
  readonly exited: Promise<number>
  state: LinkState = { kind: "connected" }
  /** Names the session on the host. */
  private readonly token = randomBytes(16).toString("hex")
  private proc: Proc | null = null
  /** The last ssh started, for `pid`. */
  private lastPid = 0
  /** The server's lines read, over every connection. */
  private received = 0
  /** The host keeps the session: `--attach` answered. */
  private attached = false
  /** A drop reconnects: see `armReconnect`. */
  private resumable = false
  /** Set by `stop` and `kill`: a lost connection is not restored. */
  private stopping = false
  private closed = false
  private resolveExited!: (code: number) => void
  /** Ends the wait before the next attempt. */
  private wake: (() => void) | null = null
  private readonly listeners: ((state: LinkState) => void)[] = []
  /** The ssh program's name, for the message of a closed link. */
  private readonly program: string

  constructor(private readonly options: LinkOptions) {
    this.client = new RpcClient((line) => this.write(line))
    this.exited = new Promise((resolve) => (this.resolveExited = resolve))
    this.program = basename(options.argv(this.token, "new")[0] ?? "ssh")
  }

  get pid(): number {
    return this.lastPid
  }

  /** Calls `listener` on every change of `state`. */
  onState(listener: (state: LinkState) => void): void {
    this.listeners.push(listener)
  }

  /** Starts a new session. Resolves with how it went; on anything but
   * `ok` or `none` the link is closed. */
  async connect(): Promise<Attempt> {
    let result: Attempt
    try {
      result = await this.attempt("new")
      if ("hello" in result && result.hello.attach === "error" && !this.stopping) {
        // The host cannot keep a session, such as with no room for its
        // socket: connect as before, without coming back after a drop.
        appendFileSync(this.options.logPath, `vstui-server --attach: ${result.hello.message}\n`)
        result = await this.attempt("plain")
      }
    } catch (e) {
      this.close(127)
      throw e
    }
    if ("hello" in result && (result.hello.attach === "ok" || result.hello.attach === "none")) {
      this.attached = result.hello.attach === "ok"
      return result
    }
    this.close("exit" in result ? result.exit : 1)
    return result
  }

  /** Lets a drop reconnect from now on, if the host keeps the session.
   * Before, while the folder opens, a drop is a failed connection. */
  armReconnect(): void {
    this.resumable = this.attached
  }

  /** While reconnecting: tries now instead of after the wait. */
  retryNow(): void {
    this.wake?.()
  }

  /** Asks the server to exit and waits for it; ends the session on the host. */
  async stop(): Promise<void> {
    this.stopping = true
    this.wake?.()
    const proc = this.proc
    if (proc && this.state.kind === "connected") {
      // A hung server or connection gets no answer: it is killed below.
      await Promise.race([this.client.call("shutdown", {}).catch(() => {}), Bun.sleep(STOP_MS)])
      try {
        proc.stdin.end()
      } catch {
        // ssh is gone already.
      }
      const timer = setTimeout(() => killGroup(proc.pid, "SIGKILL"), STOP_MS)
      await proc.exited
      clearTimeout(timer)
    } else if (proc) {
      killGroup(proc.pid, "SIGTERM")
    }
    this.close(proc ? await proc.exited : 0)
    await this.exited
  }

  /** Ends ssh at once. The session on the host waits for the grace time. */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    this.stopping = true
    this.wake?.()
    if (this.proc) killGroup(this.proc.pid, signal)
    else this.close(0)
  }

  private write(line: string): void {
    const proc = this.proc
    if (!proc || this.state.kind !== "connected") return
    try {
      proc.stdin.write(line)
      proc.stdin.flush()
    } catch {
      // ssh is gone: its exit restores the connection or fails the call.
    }
  }

  private setState(state: LinkState): void {
    this.state = state
    for (const listener of this.listeners) listener(state)
  }

  /** Starts ssh and waits for the host's first line. With `ok` or `none`,
   * the server's lines go to the client from then on, and the end of ssh
   * restores the connection or closes the link. */
  private attempt(from: From): Promise<Attempt> {
    const proc = spawnSsh(this.options.argv(this.token, from), this.options.logPath)
    this.proc = proc
    this.lastPid = proc.pid
    return new Promise((resolve) => {
      let hello: Hello | null = null
      const timer = setTimeout(() => killGroup(proc.pid, "SIGTERM"), HELLO_MS)
      const read = async () => {
        const decoder = new TextDecoder()
        let partial = ""
        for await (const chunk of proc.stdout) {
          partial += decoder.decode(chunk, { stream: true })
          let newline: number
          while ((newline = partial.indexOf("\n")) >= 0) {
            const line = partial.slice(0, newline)
            partial = partial.slice(newline + 1)
            if (hello) {
              this.received++
              this.client.receive(line + "\n")
              continue
            }
            hello = parseHello(line) ?? { attach: "error", message: line }
            clearTimeout(timer)
            // Back before the missed lines arrive, so what they start can
            // call the server.
            if (hello.attach === "ok" && typeof from === "number" && !this.stopping) {
              this.client.resume()
              this.setState({ kind: "connected" })
            }
            resolve({ hello })
          }
        }
      }
      void read()
        .catch(() => {})
        .then(() => proc.exited)
        .then((code) => {
          clearTimeout(timer)
          if (this.proc === proc) this.proc = null
          if (!hello) return resolve({ exit: code })
          if (hello.attach === "ok" || hello.attach === "none") this.lost(code)
        })
    })
  }

  /** ssh ended after it reached the session. */
  private lost(code: number): void {
    if (this.closed) return
    if (this.stopping || !this.resumable || this.state.kind !== "connected") return this.close(code)
    void this.reconnect(code)
  }

  /** Tries again and again, waiting longer each time, until the session is
   * back, gone, or the grace time is over. */
  private async reconnect(code: number): Promise<void> {
    const { host } = this.options
    this.client.suspend(new Error(t("Reconnecting to {0}…", host)))
    const delays = this.options.delaysMs ?? DELAYS_MS
    const until = Date.now() + (this.options.giveUpMs ?? GIVE_UP_MS)
    for (let attempt = 1; Date.now() < until; attempt++) {
      const delay = delays[Math.min(attempt - 1, delays.length - 1)]!
      this.setState({ kind: "reconnecting", attempt, retryAt: delay ? Date.now() + delay : null })
      if (delay) await this.pause(delay)
      if (this.stopping) break
      if (delay) this.setState({ kind: "reconnecting", attempt, retryAt: null })
      let result: Attempt
      try {
        result = await this.attempt(this.received)
      } catch {
        // ssh cannot start any more.
        break
      }
      if (this.stopping) break
      if ("hello" in result && result.hello.attach === "ok") return
      // The host answered that the session is not there: no use trying
      // again. Without an answer, ssh failed or hung: try again.
      if ("hello" in result) break
      code = result.exit
    }
    this.close(code)
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.wake = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.wake = done
    })
  }

  private close(code: number): void {
    if (this.closed) return
    this.closed = true
    this.stopping = true
    this.wake?.()
    if (this.proc) killGroup(this.proc.pid, "SIGTERM")
    this.setState({ kind: "closed" })
    this.client.close(new Error(`${this.program} exited with code ${code}`))
    this.resolveExited(code)
  }
}
