// JSON-RPC client for the vstui server: one JSON message per line.

import type { Methods, Notifications } from "@vstui/protocol"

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

  constructor(private readonly send: (line: string) => void) {}

  call<M extends keyof Methods>(method: M, params: Methods[M]["params"]): Promise<Methods[M]["result"]> {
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
}

/** Starts the server binary with `cwd` as its working folder. Its stderr goes
 * to `logPath`; `env` adds to this process's environment. */
export function spawnServer(bin: string, cwd: string, logPath: string, env?: Record<string, string>): ServerProcess {
  const proc = Bun.spawn([bin], {
    cwd,
    // Bun.spawn would pass the environment the process started with, not
    // later changes to process.env (the test preload makes one).
    env: { ...process.env, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: Bun.file(logPath),
  })
  const client = new RpcClient((line) => {
    proc.stdin.write(line)
    proc.stdin.flush()
  })

  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of proc.stdout) client.receive(decoder.decode(chunk, { stream: true }))
  })()
  void proc.exited.then((code) => client.failAll(new Error(`vstui-server exited with code ${code}`)))

  const stop = async () => {
    await client.call("shutdown", {}).catch(() => {})
    proc.stdin.end()
    await proc.exited
  }
  return { client, stop }
}
