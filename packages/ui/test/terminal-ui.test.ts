import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { KeyInput } from "../src/keymap"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { TerminalUi } from "../src/terminal-ui"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

let servers: ServerProcess[] = []
afterEach(async () => {
  await Promise.all(servers.map((s) => s.stop()))
  servers = []
})

/** A TerminalUi on a real server whose shell is /bin/sh with a fixed prompt
 * and a temp HOME. */
async function setup(): Promise<{ ui: TerminalUi; flashes: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "vstui-tui-"))
  const config = mkdtempSync(join(tmpdir(), "vstui-config-"))
  const home = mkdtempSync(join(tmpdir(), "vstui-term-home-"))
  const settings = { "terminal.integrated.shell": "/bin/sh", "terminal.integrated.env": { PS1: "$ ", HOME: home, ENV: null } }
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings))
  const server = spawnServer(SERVER, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: config })
  servers.push(server)
  await server.client.call("initialize", {})
  const flashes: string[] = []
  const host = { run: (task: () => Promise<void>) => void task(), flash: (text: string) => void flashes.push(text), empty: () => {} }
  const ui = new TerminalUi(server.client, host)
  return { ui, flashes }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000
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
  test("the exit code is reported, the closing message shows, and a key closes the terminal", async () => {
    const { ui } = await setup()
    const entry = await ui.create({ command: ["sh", "-c", "echo working; exit 4"], name: "build" })
    expect(entry.name).toBe("build")
    await until(() => entry.exited, "the exit")
    // Asked after the exit, the code is still known.
    expect(await ui.exited(entry.id)).toBe(4)
    await until(() => screenText(ui).includes("press any key to close it"), "the closing message")
    expect(screenText(ui)).toContain('terminated with exit code: 4.')
    expect(ui.model.list).toHaveLength(1)
    await ui.key(key("a"))
    expect(ui.model.list).toHaveLength(0)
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
