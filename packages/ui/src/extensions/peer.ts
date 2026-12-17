// JSON-RPC 2.0 in both directions over lines: the UI and the extension host
// each call the other and answer the other's calls.

import { t } from "../l10n"

export type MethodMap = Record<string, { params: unknown; result: unknown }>
export type NotificationMap = Record<string, unknown>

export class PeerError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

const METHOD_NOT_FOUND = -32601
const SERVER_ERROR = -32000

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }
type Message = { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }

/** `Calls`: methods this side calls; `Handles`: methods it answers;
 * `Sends` and `Hears`: notifications each way. */
export class Peer<Calls extends MethodMap, Handles extends MethodMap, Sends extends NotificationMap, Hears extends NotificationMap> {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly handlers = new Map<string, (params: never) => unknown>()
  private readonly listeners = new Map<string, (params: never) => void>()
  private partial = ""

  constructor(private readonly send: (line: string) => void) {}

  /** Calls a method of the other side. With `timeoutMs`, a call without an
   * answer by then fails. */
  call<M extends keyof Calls & string>(method: M, params: Calls[M]["params"], timeoutMs?: number): Promise<Calls[M]["result"]> {
    const id = this.nextId++
    const result = new Promise<Calls[M]["result"]>((resolve, reject) => {
      const pending: Pending = { resolve: resolve as (value: unknown) => void, reject }
      if (timeoutMs !== undefined) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(t("{0} timed out", method)))
        }, timeoutMs)
      }
      this.pending.set(id, pending)
    })
    this.write({ id, method, params })
    return result
  }

  notify<N extends keyof Sends & string>(method: N, params: Sends[N]): void {
    this.write({ method, params })
  }

  /** Answers calls of `method`. A thrown error goes back as the error. */
  handle<M extends keyof Handles & string>(
    method: M,
    handler: (params: Handles[M]["params"]) => Handles[M]["result"] | Promise<Handles[M]["result"]>,
  ): void {
    this.handlers.set(method, handler as (params: never) => unknown)
  }

  on<N extends keyof Hears & string>(method: N, listener: (params: Hears[N]) => void): void {
    this.listeners.set(method, listener as (params: never) => void)
  }

  /** Feeds output of the other side. Lines may arrive split across chunks. */
  receive(chunk: string): void {
    this.partial += chunk
    let newline: number
    while ((newline = this.partial.indexOf("\n")) >= 0) {
      const line = this.partial.slice(0, newline)
      this.partial = this.partial.slice(newline + 1)
      if (line.trim()) this.dispatch(line)
    }
  }

  /** Rejects every call still waiting for an answer. */
  failAll(error: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(error)
    }
    this.pending.clear()
  }

  private write(message: Message): void {
    this.send(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }

  private dispatch(line: string): void {
    let msg: Message
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.method !== undefined && typeof msg.id === "number") return void this.answer(msg.id, msg.method, msg.params)
    if (msg.method !== undefined) {
      try {
        this.listeners.get(msg.method)?.(msg.params as never)
      } catch {
        // A listener's error is its own; the connection goes on.
      }
      return
    }
    if (typeof msg.id !== "number") return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (p.timer) clearTimeout(p.timer)
    if (msg.error) p.reject(new PeerError(msg.error.code, msg.error.message))
    else p.resolve(msg.result)
  }

  private async answer(id: number, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method)
    if (!handler) return this.write({ id, error: { code: METHOD_NOT_FOUND, message: `Unknown method ${method}` } })
    try {
      const result = await handler(params as never)
      this.write({ id, result: result ?? null })
    } catch (e) {
      this.write({ id, error: { code: SERVER_ERROR, message: e instanceof Error ? e.message : String(e) } })
    }
  }
}
