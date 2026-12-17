// A debug adapter for the end-to-end tests: it speaks DAP on stdin and
// stdout and "runs" the launch configuration's `program` file line by line.
// It stops at the first breakpoint, steps one line per Step Over, and ends
// on Continue. It never answers the expression `hang`. With `launchLog` in
// the configuration, each launch adds a line to that file.

import { appendFileSync } from "node:fs"

let seq = 0
let program = ""
let line = 1
let breakpoints: number[] = []

function send(message: Record<string, unknown>): void {
  const body = JSON.stringify({ seq: ++seq, ...message })
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
}

const emit = (name: string, body: unknown = {}) => send({ type: "event", event: name, body })

function stop(reason: string): void {
  emit("stopped", { reason, threadId: 1, allThreadsStopped: true })
}

function handle(request: { seq: number; command: string; arguments?: Record<string, any> }): void {
  const reply = (body: unknown = {}, success = true, message?: string) =>
    send({ type: "response", request_seq: request.seq, command: request.command, success, body, ...(message ? { message } : {}) })
  const args = request.arguments ?? {}
  switch (request.command) {
    case "initialize":
      return reply({ supportsConfigurationDoneRequest: true, supportsSetVariable: true })
    case "launch":
      program = String(args.program)
      if (args.launchLog) appendFileSync(String(args.launchLog), "launch\n")
      reply()
      emit("output", { category: "stdout", output: `started ${program.split("/").pop()}\n` })
      return emit("initialized")
    case "setBreakpoints":
      breakpoints = (args.breakpoints ?? []).map((b: { line: number }) => b.line)
      return reply({ breakpoints: breakpoints.map((l, i) => ({ id: i + 1, verified: true, line: l })) })
    case "setExceptionBreakpoints":
      return reply()
    case "configurationDone":
      reply()
      if (breakpoints.length === 0) return finish()
      line = Math.min(...breakpoints)
      return stop("breakpoint")
    case "threads":
      return reply({ threads: [{ id: 1, name: "main" }] })
    case "stackTrace":
      return reply({ stackFrames: [{ id: 1000 + line, name: "main", source: { path: program, name: "main.c" }, line, column: 1 }], totalFrames: 1 })
    case "scopes":
      return reply({ scopes: [{ name: "Locals", variablesReference: 1, expensive: false }] })
    case "variables":
      return reply({ variables: [{ name: "count", value: String(line * 10), type: "int", variablesReference: 0 }] })
    case "evaluate":
      // An expression that never ends, as `time.sleep(30)` would.
      if (args.expression === "hang") return
      return reply({ result: `${args.expression}=${line}`, variablesReference: 0 })
    case "next":
      reply()
      line++
      return stop("step")
    case "continue":
      reply({ allThreadsContinued: true })
      return finish()
    case "disconnect":
      reply()
      return process.exit(0)
    default:
      return reply({}, false, `fake-dap does not know ${request.command}`)
  }
}

function finish(): void {
  emit("output", { category: "stdout", output: "done\n" })
  emit("exited", { exitCode: 0 })
  emit("terminated")
}

let buffer = Buffer.alloc(0)
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n")
    if (end < 0) return
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())?.[1])
    if (buffer.length < end + 4 + length) return
    const body = buffer.subarray(end + 4, end + 4 + length).toString()
    buffer = buffer.subarray(end + 4 + length)
    handle(JSON.parse(body))
  }
})
process.stdin.on("end", () => process.exit(0))
