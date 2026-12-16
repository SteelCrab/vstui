// The app's window lifecycle: local and remote windows in one terminal, with
// the real server binary and a fake ssh.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { App } from "../src/app"
import { STALL_MS } from "../src/workbench"
import type { LaunchTarget } from "../src/cli"
import { fakeSsh, removeFakes, type FakeSsh, type FakeSshOptions } from "./fake-ssh"

// Each connection copies the debug server binary to the fake remote home.
setDefaultTimeout(30_000)

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")
const SIZE = { width: 100, height: 24 }

type Env = { t: TestRendererSetup; app: App; ssh: FakeSsh; local: string; remote: string; config: string; quits: number }
let env: Env | null = null

afterEach(async () => {
  if (!env) return
  await env.app.quit()
  await env.t.dispose()
  env = null
  removeFakes()
})

async function setup(target: LaunchTarget = { kind: "local" }, sshOptions: FakeSshOptions = {}): Promise<Env> {
  const ssh = fakeSsh(sshOptions)
  const local = realpathSync(mkdtempSync(join(tmpdir(), "vstui-app-local-")))
  writeFileSync(join(local, "local.txt"), "on this machine\n")
  const remote = join(ssh.home, "proj")
  mkdirSync(remote)
  writeFileSync(join(remote, "hello.txt"), "hi there\n")
  const config = mkdtempSync(join(tmpdir(), "vstui-app-config-"))
  const sshConfig = join(config, "ssh_config")
  writeFileSync(sshConfig, "Host box\n  HostName box.example\n")
  writeFileSync(join(config, "settings.json"), JSON.stringify({ "remote.SSH.path": ssh.path, "remote.SSH.configFile": sshConfig }))
  const t = await createTestRenderer({ ...SIZE, exitOnCtrlC: false })
  const e: Env = { t, ssh, local, remote, config, quits: 0, app: undefined as never }
  e.app = new App(t.renderer, {
    serverBinary: SERVER,
    localFolder: local,
    logDir: mkdtempSync(join(tmpdir(), "vstui-app-logs-")),
    env: { VSTUI_CONFIG_DIR: config, HOME: mkdtempSync(join(tmpdir(), "vstui-app-home-")) },
    onQuit: () => void e.quits++,
    clipboard: { write: () => {} },
  })
  env = e
  await e.app.start(target)
  return e
}

async function until(t: TestRendererSetup, pred: (frame: string) => boolean, what: string, ms = 8000): Promise<string> {
  const deadline = Date.now() + ms
  let frame = ""
  while (Date.now() < deadline) {
    await t.renderOnce()
    frame = t.captureCharFrame()
    if (pred(frame)) return frame
    await Bun.sleep(10)
  }
  throw new Error(`screen never showed ${what}:\n${frame}`)
}

/** Whether a process runs with `text` in its command line. */
function running(text: string): boolean {
  return Bun.spawnSync(["pgrep", "-f", text]).exitCode === 0
}

const shows = (t: TestRendererSetup, text: string) => until(t, (f) => f.includes(text), JSON.stringify(text))

async function palette(t: TestRendererSetup, command: string): Promise<void> {
  t.mockInput.pressKey("F1")
  await t.mockInput.typeText(command)
  await shows(t, command)
  t.mockInput.pressEnter()
}

/** Connect to Host from the palette: the config's host, then `folder`. */
async function connect(t: TestRendererSetup, folder: string): Promise<void> {
  await palette(t, "Remote-SSH: Connect to Host...")
  await shows(t, "Select a host")
  await shows(t, "box")
  t.mockInput.pressEnter()
  await shows(t, "Folder on box")
  await t.mockInput.typeText(folder)
  t.mockInput.pressEnter()
}

describe("app", () => {
  test("connect to a host, edit and save a remote file, then close the connection", async () => {
    const { t, remote, config } = await setup()
    await shows(t, "local.txt")
    await connect(t, "~/proj")
    let frame = await shows(t, "SSH: box")
    frame = await shows(t, "hello.txt")
    expect(frame).toContain("PROJ")
    expect(frame).not.toContain("local.txt")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("hello")
    await shows(t, "hello.txt")
    t.mockInput.pressEnter()
    await shows(t, "hi there")
    await t.mockInput.typeText("oh ")
    await shows(t, "oh hi there")
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Saved hello.txt")
    expect(readFileSync(join(remote, "hello.txt"), "utf8")).toBe("oh hi there\n")
    expect(JSON.parse(readFileSync(join(config, "recent-remotes.json"), "utf8"))).toEqual([{ host: "box", path: remote }])
    await palette(t, "Remote: Close Remote Connection")
    frame = await shows(t, "local.txt")
    expect(frame).not.toContain("SSH: box")
    expect(frame).not.toContain("hello.txt")
  })

  test("unsaved changes in the remote window are saved before closing the connection", async () => {
    const { t, remote } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    await shows(t, "hello.txt")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("hello")
    t.mockInput.pressEnter()
    await shows(t, "hi there")
    await t.mockInput.typeText("!")
    await shows(t, "!hi there")
    await palette(t, "Remote: Close Remote Connection")
    await shows(t, "Save changes to 1 file")
    await shows(t, "Save All")
    t.mockInput.pressEnter()
    await shows(t, "local.txt")
    expect(readFileSync(join(remote, "hello.txt"), "utf8")).toBe("!hi there\n")
  })

  test("closing the connection returns to the folder vstui opened", async () => {
    const sub = realpathSync(mkdtempSync(join(tmpdir(), "vstui-app-sub-")))
    writeFileSync(join(sub, "opened.txt"), "x\n")
    const { t } = await setup({ kind: "local", path: sub })
    await shows(t, "opened.txt")
    await connect(t, "~/proj")
    await shows(t, "SSH: box")
    await palette(t, "Remote: Close Remote Connection")
    const frame = await until(t, (f) => f.includes("opened.txt") && !f.includes("SSH: box"), "the opened folder")
    expect(frame).not.toContain("local.txt")
  })

  test("a failed connection leaves a working local window with ssh's error", async () => {
    const { t } = await setup({ kind: "local" }, { before: "echo 'box: Permission denied (publickey).' >&2; exit 255" })
    await shows(t, "local.txt")
    await connect(t, "~/proj")
    await shows(t, "Permission denied (publickey)")
    // The local window still works.
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("local")
    t.mockInput.pressEnter()
    await shows(t, "on this machine")
    expect(t.captureCharFrame()).not.toContain("SSH: box")
  })

  test("a remote start that fails opens the local folder with the error", async () => {
    const { t } = await setup({ kind: "remote", host: "box", path: "~/proj" }, { uname: { os: "Plan9", arch: "mips" } })
    const frame = await until(t, (f) => f.includes("local.txt") && f.includes("Plan9 mips"), "the local folder and the error")
    expect(frame).not.toContain("SSH: box")
  })

  test("a dropped connection offers to reconnect, and Enter does", async () => {
    const { t, app, remote } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "hello.txt")
    app.current!.server.kill()
    await shows(t, "Disconnected from box")
    await shows(t, "Reconnect")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("hello.txt") && !f.includes("Disconnected"), "the folder again")
    expect(t.captureCharFrame()).toContain("SSH: box")
    expect(app.current!.target).toEqual({ kind: "remote", host: "box", path: remote })
  })

  test("edits typed while connecting are asked about before the window closes: Cancel keeps them", async () => {
    const { t, local, app, ssh } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "local.txt")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("local")
    t.mockInput.pressEnter()
    await shows(t, "on this machine")
    await connect(t, "~/proj")
    await shows(t, "Connecting to box…")
    await t.mockInput.typeText("zz")
    await shows(t, "zzon this machine")
    await shows(t, "Save changes to 1 file before leaving this window?")
    await t.mockInput.typeText("cancel")
    await shows(t, "Cancel")
    t.mockInput.pressEnter()
    const frame = await until(t, (f) => f.includes("zzon this machine") && !f.includes("Cancel"), "the question closed")
    expect(frame).toContain("zzon this machine")
    expect(frame).not.toContain("SSH: box")
    expect(app.current!.target.kind).toBe("local")
    expect(readFileSync(join(local, "local.txt"), "utf8")).toBe("on this machine\n")
    // The new connection's server stopped.
    await until(t, () => !running(ssh.home), "the remote server stopped")
  })

  test("edits typed while connecting: Save All saves them, then the window switches", async () => {
    const { t, local } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "local.txt")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("local")
    t.mockInput.pressEnter()
    await shows(t, "on this machine")
    await connect(t, "~/proj")
    await shows(t, "Connecting to box…")
    await t.mockInput.typeText("zz")
    await shows(t, "Save All")
    t.mockInput.pressEnter()
    await shows(t, "SSH: box")
    expect(readFileSync(join(local, "local.txt"), "utf8")).toBe("zzon this machine\n")
  })

  test("a second connect while one is under way says so", async () => {
    const { t } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "local.txt")
    await connect(t, "~/proj")
    await shows(t, "Connecting to box…")
    await connect(t, "~/proj")
    await shows(t, "Already connecting to box…")
    await shows(t, "SSH: box")
  })

  test("a remote start shows the local window with the progress; Ctrl+Q works while connecting", async () => {
    const e = await setup({ kind: "remote", host: "box", path: "~/proj" }, { before: "sleep 2" })
    await until(e.t, (f) => f.includes("local.txt") && f.includes("Connecting to box…"), "the local window and the progress")
    const started = Date.now()
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit", 3000)
    expect(Date.now() - started).toBeLessThan(3000)
  })

  test("Quit works when the remote server stops answering", async () => {
    const e = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(e.t, "hello.txt")
    const pid = e.app.current!.server.pid
    process.kill(pid, "SIGSTOP")
    try {
      const answered = await Promise.race([e.app.current!.server.client.call("settings/get", {}).then(() => true), Bun.sleep(300).then(() => false)])
      expect(answered).toBe(false)
      e.t.mockInput.pressKey("p", { ctrl: true })
      await e.t.mockInput.typeText("hello")
      await Bun.sleep(STALL_MS + 200)
      e.t.mockInput.pressKey("q", { ctrl: true })
      await until(e.t, () => e.quits === 1, "a quit", 10_000)
    } finally {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
  })

  test("Ctrl+Q quits once and stops the servers", async () => {
    const e = await setup()
    await shows(e.t, "local.txt")
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
    expect(e.app.current).toBeNull()
  })
})
