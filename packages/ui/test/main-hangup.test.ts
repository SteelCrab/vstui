// The real UI (main.ts) in a pseudo-terminal: when its terminal goes away
// or it gets SIGHUP or SIGTERM, it ends, and so do its servers, its
// extension host and the shell of its integrated terminal.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { closeSync, openSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { running } from "./process"
import { tempDir } from "./temp"

setDefaultTimeout(60_000)

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")
const MAIN = join(import.meta.dir, "../src/main.ts")
/** How long the UI and everything it started may take to end. */
const END_MS = 5000

type Ui = { proc: Bun.Subprocess; terminal: Bun.Terminal; endInput: () => void }

let started: Bun.Subprocess[] = []
let left: number[] = []
afterEach(() => {
  // A failed test leaves nothing running.
  for (const pid of left) kill(pid, "SIGKILL")
  for (const proc of started) proc.kill("SIGKILL")
  started = []
  left = []
})

function kill(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Gone.
  }
}

/** Whether `pid` still runs: a zombie has ended (see ./process). */
const alive = running

type Proc = { pid: number; name: string }

/** Every process below `root`, with the name of its program. */
function descendants(root: number): Proc[] {
  const out = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,comm="]).stdout.toString()
  const children = new Map<number, Proc[]>()
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) continue
    const ppid = Number(match[2])
    const name = match[3]!.trim().split("/").pop()!.replace(/^-/, "")
    children.set(ppid, [...(children.get(ppid) ?? []), { pid: Number(match[1]), name }])
  }
  const found: Proc[] = []
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      found.push(child)
      walk(child.pid)
    }
  }
  walk(root)
  return found
}

async function until(check: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`never saw ${what}`)
    await Bun.sleep(25)
  }
}

/** Whether `check` holds within `ms`. */
async function within(check: () => boolean, ms: number): Promise<boolean> {
  return until(check, "", ms).then(
    () => true,
    () => false,
  )
}

/** Starts the UI on a folder with one file, opens the integrated terminal,
 * and returns once its shell runs; `left` gets every process it started.
 * With `fifo`, its stdin is a pipe in place of the terminal, fed from a
 * named pipe, which `endInput` closes. (cat passes the end on: bun on macOS
 * does not see the end of a named pipe.) */
async function startUi(fifo = false): Promise<Ui> {
  const ws = tempDir("vstui-hangup-ws-")
  writeFileSync(join(ws, "hello.txt"), "hello\n")
  const config = tempDir("vstui-hangup-config-")
  const home = tempDir("vstui-hangup-home-")
  const settings = {
    "security.workspace.trust.enabled": false,
    "terminal.integrated.shell": "/bin/sh",
    "terminal.integrated.env": { PS1: "$ ", HOME: home, ENV: null },
  }
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings))
  let screen = ""
  const decoder = new TextDecoder()
  const input = join(config, "input")
  if (fifo) Bun.spawnSync(["mkfifo", input])
  const argv = fifo ? ["sh", "-c", 'cat "$0" | exec "$@"', input, process.execPath, MAIN, ws] : [process.execPath, MAIN, ws]
  const proc = Bun.spawn(argv, {
    cwd: ws,
    // TMPDIR: the UI writes its server logs to the temp folder.
    env: { ...process.env, VSTUI_SERVER: SERVER, VSTUI_CONFIG_DIR: config, HOME: home, TMPDIR: tempDir("vstui-hangup-tmp-"), TERM: "xterm-256color" },
    terminal: { cols: 100, rows: 30, data: (_t, data) => void (screen += decoder.decode(data, { stream: true })) },
  })
  started.push(proc)
  const terminal = proc.terminal!
  // Opening a named pipe to write waits for its reader, cat.
  const fd = fifo ? openSync(input, "w") : -1
  const send = (text: string) => (fifo ? writeSync(fd, text) : terminal.write(text))
  const query = /\x1b_Gi=(\d+),s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\/
  await until(() => query.test(screen), "the Kitty graphics query")
  send("\x1b_Gi=" + query.exec(screen)![1] + ";OK\x1b\\")
  await until(() => screen.includes("Claude Code"), "the chat workspace")
  // The shell of the integrated terminal, /bin/sh (dash or bash), is a
  // child of a server.
  const shell = () => descendants(proc.pid).some((p) => ["sh", "dash", "bash"].includes(p.name))
  // The command palette: F1, then the command. The test cannot see when
  // the palette is ready on a slow machine: it tries again if no shell came.
  for (let attempt = 0; attempt < 3 && !shell(); attempt++) {
    if (attempt > 0) {
      // Escape closes what the last attempt opened.
      send("\x1b")
      await Bun.sleep(300)
    }
    send("\x1bOP")
    await Bun.sleep(500)
    send("View: Toggle Terminal")
    await Bun.sleep(500)
    send("\r")
    await within(shell, 5000)
  }
  if (!shell()) throw new Error("no shell in the integrated terminal")
  left = descendants(proc.pid).map((p) => p.pid)
  return { proc, terminal, endInput: () => closeSync(fd) }
}

/** The UI and every process it started end within `END_MS`. */
async function expectAllEnded(ui: Ui): Promise<void> {
  const pids = [ui.proc.pid, ...left]
  const end = Date.now() + END_MS
  while (pids.some(alive) && Date.now() < end) await Bun.sleep(50)
  expect(pids.filter(alive)).toEqual([])
}

describe("the UI ends with its terminal", () => {
  test("on SIGHUP: the UI, its servers, the extension host and the shell end", async () => {
    const ui = await startUi()
    // Servers, the extension host and the shell.
    expect(left.length).toBeGreaterThanOrEqual(4)
    ui.proc.kill("SIGHUP")
    await expectAllEnded(ui)
  })

  test("on SIGTERM, the same", async () => {
    const ui = await startUi()
    ui.proc.kill("SIGTERM")
    await expectAllEnded(ui)
  })

  test("when the terminal closes, the same", async () => {
    const ui = await startUi()
    ui.terminal.close()
    await expectAllEnded(ui)
  })

  test("when stdin ends without a SIGHUP, the same", async () => {
    const ui = await startUi(true)
    ui.endInput()
    await expectAllEnded(ui)
    expect(await ui.proc.exited).toBe(129)
  })
})
