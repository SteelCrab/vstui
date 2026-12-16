import { describe, expect, test } from "bun:test"
import type { DebugRunInTerminalParams } from "@vstui/protocol"
import { DebugUi, terminalSpec, type DebugHost } from "../src/debug-ui"
import type { RpcClient } from "../src/rpc"

/** A DebugUi on a fake server: `notify` sends it a notification. */
function debugUi() {
  const handlers = new Map<string, (params: unknown) => void>()
  const rpc = { on: (method: string, handler: (params: unknown) => void) => handlers.set(method, handler), call: async () => ({}) } as unknown as RpcClient
  const flashes: string[] = []
  let runs = 0
  const host = {
    run: (task: () => Promise<void>) => {
      runs++
      void task()
    },
    flash: (text: string) => flashes.push(text),
  } as unknown as DebugHost
  const ui = new DebugUi(rpc, host)
  const notify = (method: string, params: unknown) => handlers.get(method)!(params)
  return { ui, notify, flashes, runs: () => runs }
}

describe("output", () => {
  test("is added to the console once per frame, however many notifications come", async () => {
    const { ui, notify, runs } = debugUi()
    for (let i = 0; i < 500; i++) notify("debug/output", { category: "stdout", output: `line ${i}\n` })
    expect(ui.console.lines.length).toBe(0)
    await Bun.sleep(40)
    expect(ui.console.lines.length).toBe(500)
    expect(ui.console.lines.at(-1)!.text).toBe("line 499")
    expect(runs()).toBeLessThanOrEqual(2)
  })

  test("important output flashes at most once a second", async () => {
    const { notify, flashes } = debugUi()
    notify("debug/output", { category: "important", output: "first\n" })
    await Bun.sleep(40)
    for (let i = 0; i < 20; i++) {
      notify("debug/output", { category: "important", output: `again ${i}\n` })
      await Bun.sleep(5)
    }
    await Bun.sleep(40)
    expect(flashes).toEqual(["first"])
  })
})

test("a flash shows the last line of important output", async () => {
  const { notify, flashes } = debugUi()
  notify("debug/output", { category: "important", output: "Waiting for go…\nRun ended with exit code 1.\n" })
  await Bun.sleep(40)
  expect(flashes).toEqual(["Run ended with exit code 1."])
})

test("a program the adapter runs in a terminal is shown there, not focused, in a reused terminal", () => {
  const params: DebugRunInTerminalParams = { id: 1, title: null, cwd: "/w", args: ["python3", "main.py"], env: { A: "1", B: null } }
  expect(terminalSpec(params, "Run")).toEqual({
    command: ["python3", "main.py"],
    name: "Debug: Run",
    cwd: "/w",
    env: { A: "1", B: null },
    reveal: "always",
    focus: false,
    reuse: true,
  })
})
