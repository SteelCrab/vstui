import { afterEach, describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { KeyInput } from "../src/keymap"
import { RpcClient, spawnServer, type ServerProcess } from "../src/rpc"
import { TerminalUi } from "../src/terminal-ui"
import { tempDir } from "./temp"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

let servers: ServerProcess[] = []
afterEach(async () => {
  await Promise.all(servers.map((s) => s.stop()))
  servers = []
})

/** A TerminalUi on a real server whose shell is /bin/sh with a fixed prompt
 * and a temp HOME. */
async function setup() {
  const dir = tempDir("vstui-tui-")
  const config = tempDir("vstui-config-")
  const home = tempDir("vstui-term-home-")
  const settings = { "terminal.integrated.shell": "/bin/sh", "terminal.integrated.env": { PS1: "$ ", HOME: home, ENV: null } }
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings))
  const server = spawnServer(SERVER, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: config })
  servers.push(server)
  await server.client.call("initialize", {})
  const flashes: string[] = []
  const removed: number[] = []
  const host = { run: (task: () => Promise<void>) => void task(), flash: (text: string) => void flashes.push(text), removed: (id: number) => void removed.push(id) }
  const ui = new TerminalUi(server.client, host)
  return { ui, flashes, removed }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > end) throw new Error(`never saw ${what}`)
    await Bun.sleep(10)
  }
}

const key = (name: string): KeyInput => ({ name, sequence: name, ctrl: false, shift: false, meta: false, option: false })
const screenText = (ui: TerminalUi) => {
  const screen = ui.model.current()!.screen
  return screen.lines.map((_, i) => screen.rowText(i)).join("")
}

describe("command terminals, as tasks use them", () => {
  test("copy rejoins soft wraps with spaces but keeps hard breaks even at the right edge", async () => {
    const { ui } = await setup()
    ui.guessWidth(10)
    const entry = await ui.create({ command: ["sh", "-c", "printf 'echo test hello\\n1234567890\\nnext'; read line"] })
    await until(() => entry.screen.rowText(3) === "next", "wrapped output")
    entry.screen.selection = { start: { row: 0, col: 0 }, end: { row: 3, col: 3 } }
    expect(ui.takeSelection()).toBe("echo test hello\n1234567890\nnext")
    await ui.close(entry.id)
  })

  test("the exit code is reported, the closing message shows, and a key closes the terminal", async () => {
    const { ui, removed } = await setup()
    const entry = await ui.create({ command: ["sh", "-c", "echo working; exit 4"], name: "build" })
    expect(entry.name).toBe("build")
    await until(() => entry.exited, "the exit")
    // Asked after the exit, the code is still known.
    expect(await ui.exited(entry.id)).toBe(4)
    await until(() => screenText(ui).includes("press any key to close it"), "the closing message")
    expect(screenText(ui)).toContain('terminated with exit code: 4.')
    expect(ui.model.list).toHaveLength(1)
    expect(removed).toEqual([])
    await ui.key(key("a"))
    expect(ui.model.list).toHaveLength(0)
    expect(removed).toEqual([entry.id])
  })

  test("a reused terminal receives output and exit even before the previous kill reply", async () => {
    const requests: string[] = []
    const rpc = new RpcClient((line) => requests.push(JSON.parse(line).method))
    const ui = new TerminalUi(rpc, { run: (task) => void task(), removed() {}, flash() {} })
    const old = ui.model.add(1, "build", true)
    old.exited = true
    const output: string[] = []
    const pending = ui.create({ command: ["echo", "ready"], replace: old.id, onOutput: (text) => output.push(text) })
    const line = (message: object) => JSON.stringify(message) + "\n"
    const screen = { id: 2, cols: 80, rows: 2, cursor: old.screen.cursor, modes: old.screen.modes }
    rpc.receive(
      line({ id: 1, result: { id: 2, name: "build" } }) +
      line({ method: "terminal/output", params: { id: 2, data: "ready" } }) +
      line({ method: "terminal/screen", params: { ...screen, lines: [{ row: 0, runs: [{ text: "ready" }] }] } }),
    )
    await Promise.resolve()
    expect(requests).toEqual(["terminal/create", "terminal/kill"])
    rpc.receive(line({ method: "terminal/exit", params: { id: 2, code: 0 } }) + line({ id: 2, result: null }))
    const entry = await pending
    expect(entry.exited).toBe(true)
    expect(entry.code).toBe(0)
    expect(screenText(ui)).toBe("ready")
    expect(output).toEqual(["ready"])
    expect(ui.model.list).toHaveLength(1)
  })

  test("killing a running command ends its wait with no code", async () => {
    const { ui } = await setup()
    const entry = await ui.create({ command: ["sh", "-c", "sleep 30"] })
    const code = ui.exited(entry.id)
    await ui.kill()
    expect(await code).toBeNull()
  })
})

describe("rename", () => {
  test("renaming an inactive tab does not rename or focus another shell", async () => {
    const { ui } = await setup()
    const first = await ui.create({ command: ["sh", "-c", "sleep 30"] })
    const second = await ui.create({ command: ["sh", "-c", "sleep 30"] })
    ui.rename("build", first.id)
    expect(first.name).toBe("build")
    expect(second.name).toBe("sh")
    expect(ui.model.current()).toBe(second)
    await ui.close(first.id)
    ui.rename("stale", first.id)
    expect(second.name).toBe("sh")
    await ui.close(second.id)
  })


  test("a name renames the terminal; an empty one gives back its own name", async () => {
    const { ui } = await setup()
    const entry = await ui.create({ command: ["sh", "-c", "sleep 30"] })
    expect(entry.name).toBe("sh")
    ui.rename("build")
    expect(entry.name).toBe("build")
    ui.rename("  ")
    expect(entry.name).toBe("sh")
    await ui.kill()
  })
})

test("a background shell exit reports only that shell and keeps the active process running", async () => {
  const { ui, removed, flashes } = await setup()
  const first = await ui.create()
  const second = await ui.create()
  ui.select(first.id)
  const ended = ui.exited(first.id)
  await ui.send("exit 7\r")
  ui.select(second.id)
  expect(await ended).toBe(7)
  expect(removed).toEqual([first.id])
  expect(flashes).toHaveLength(1)
  expect(ui.model.current()).toBe(second)
  await ui.close(second.id)
  expect(removed).toEqual([first.id, second.id])
})

test("two split shells report their own PTY sizes and only receive input while selected", async () => {
  const { ui } = await setup()
  const left = await ui.create()
  const right = await ui.create()
  ui.resizePane(left, 37, 9)
  ui.resizePane(right, 53, 12)
  await until(() => left.screen.cols === 37 && right.screen.cols === 53, "separate terminal sizes")
  ui.select(left.id)
  await ui.send("echo left-ready && stty size\r")
  ui.select(right.id)
  await ui.send("echo right-ready && stty size\r")
  const sizes = (entry: typeof left) => entry.screen.lines.map((_, i) => entry.screen.rowText(i).trim())
  await until(() => sizes(left).includes("9 37") && sizes(right).includes("12 53"), "PTY dimensions")
  expect(sizes(left)).not.toContain("12 53")
  expect(sizes(right)).not.toContain("9 37")
  expect(sizes(left)).not.toContain("right-ready")
  expect(sizes(right)).not.toContain("left-ready")
  await ui.close(left.id)
  expect(ui.model.current()).toBe(right)
})
