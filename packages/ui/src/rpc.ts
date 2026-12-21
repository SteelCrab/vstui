// JSON-RPC client for the vstui server: one JSON message per line.

import type { Methods, Notifications } from "@vstui/protocol"
import { basename } from "node:path"

export class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

export class RpcClient {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly handlers = new Map<string, (params: unknown) => void>()
  private partial = ""
  /** Set once the server is gone: every call fails with it. */
  private closed: Error | null = null
  /** Set while the connection is down but may come back: calls fail with
   * it, and nothing is closed. */
  private suspended: Error | null = null
  private readonly closeListeners: (() => void)[] = []

  constructor(private readonly send: (line: string) => void) {}

  call<M extends keyof Methods>(method: M, params: Methods[M]["params"]): Promise<Methods[M]["result"]> {
    const failed = this.closed ?? this.suspended
    if (failed) return Promise.reject(failed)
    const id = this.nextId++
    const result = new Promise<Methods[M]["result"]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
    })
    this.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    return result
  }

  /** Sets the handler of a notification the server sends without a request. */
  on<N extends keyof Notifications>(method: N, handler: (params: Notifications[N]) => void): void {
    this.handlers.set(method, handler as (params: unknown) => void)
  }

  /** Feeds raw output of the server. Lines may arrive split across chunks. */
  receive(chunk: string): void {
    this.partial += chunk
    let newline: number
    while ((newline = this.partial.indexOf("\n")) >= 0) {
      const line = this.partial.slice(0, newline)
      this.partial = this.partial.slice(newline + 1)
      if (line.trim()) this.dispatch(line)
    }
  }

  failAll(error: Error): void {
    for (const p of this.pending.values()) p.reject(error)
    this.pending.clear()
  }

  /** The connection dropped and is being restored: fails the calls under
   * way, whose answers may never come, and every call until `resume`. */
  suspend(error: Error): void {
    if (this.closed) return
    this.suspended = error
    this.partial = ""
    this.failAll(error)
  }

  /** The connection is back. */
  resume(): void {
    this.suspended = null
  }

  /** Fails every pending call and every later one: the server is gone. */
  close(error: Error): void {
    if (this.closed) return
    this.closed = error
    this.failAll(error)
    for (const listener of this.closeListeners.splice(0)) listener()
  }

  /** Calls `listener` once the server is gone; at once if it is. */
  onClose(listener: () => void): void {
    if (this.closed) listener()
    else this.closeListeners.push(listener)
  }

  private dispatch(line: string): void {
    let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (typeof msg.id !== "number") {
      if (msg.method) this.handlers.get(msg.method)?.(msg.params)
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.error) p.reject(new RpcFailure(msg.error.code, msg.error.message))
    else p.resolve(msg.result)
  }
}

export type ServerProcess = {
  client: RpcClient
  /** Asks the server to exit and waits for it. */
  stop: () => Promise<void>
  /** Resolves with the exit code when the process ends. */
  exited: Promise<number>
  /** Ends the process at once, with SIGTERM unless told otherwise. */
  kill: (signal?: NodeJS.Signals) => void
  pid: number
}

export type SpawnOptions = {
  cwd: string
  /** Gets the process's stderr. */
  logPath: string
  /** Adds to this process's environment. */
  env?: Record<string, string>
}

/** How long `stop` waits for an answer to `shutdown`, then for the exit
 * before it kills the process; a stopped process ignores anything else. */
const STOP_MS = 3000

/** Starts the server binary with `cwd` as its working folder. Its stderr goes
 * to `logPath`; `env` adds to this process's environment. */
export function spawnServer(bin: string, cwd: string, logPath: string, env?: Record<string, string>): ServerProcess {
  return spawnRpc([bin], { cwd, logPath, env })
}

/** Starts a command that speaks JSON-RPC on its stdin and stdout: the server,
 * or ssh running it on another host. It runs in its own session with piped
 * stdin, so it can neither read nor draw on the UI's terminal. */
export function spawnRpc(argv: string[], options: SpawnOptions): ServerProcess {
  const proc = Bun.spawn(argv, {
    cwd: options.cwd,
    // Bun.spawn would pass the environment the process started with, not
    // later changes to process.env (the test preload makes one).
    env: { ...process.env, ...options.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: Bun.file(options.logPath),
    detached: true,
  })
  const client = new RpcClient((line) => {
    try {
      proc.stdin.write(line)
      proc.stdin.flush()
    } catch {
      // The process is gone: its exit fails the call.
    }
  })

  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of proc.stdout) client.receive(decoder.decode(chunk, { stream: true }))
  })()
  const exited = proc.exited.then((code) => {
    client.close(new Error(`${basename(argv[0]!)} exited with code ${code}`))
    return code
  })

  const stop = async () => {
    // A hung server or connection gets no answer: it is killed below.
    await Promise.race([client.call("shutdown", {}).catch(() => {}), Bun.sleep(STOP_MS)])
    try {
      proc.stdin.end()
    } catch {
      // The process is gone already.
    }
    const timer = setTimeout(() => killGroup(proc.pid, "SIGKILL"), STOP_MS)
    await exited
    clearTimeout(timer)
  }
  return { client, stop, exited, kill: (signal = "SIGTERM") => killGroup(proc.pid, signal), pid: proc.pid }
}

/** Signals a process started with `detached` and everything it started:
 * it leads its own process group. */
export function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal)
  } catch {
    // Gone already.
  }
}
