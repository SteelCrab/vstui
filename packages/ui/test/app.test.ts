// The app's window lifecycle: local and remote windows in one terminal, with
// the real server binary and a fake ssh.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { App, type AppOptions } from "../src/app"
import { killGroup } from "../src/rpc"
import { processLauncher, type HostConnection } from "../src/extensions/client"
import { currentLocale, setMessages } from "../src/l10n"
import { STALL_MS } from "../src/workbench"
import type { LaunchTarget } from "../src/cli"
import { writeExtension } from "./extension-harness"
import { fakeSsh, removeFakes, type FakeSsh, type FakeSshOptions } from "./fake-ssh"
import { tempDir } from "./temp"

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
  setMessages("en", {})
})

async function setup(
  target: LaunchTarget = { kind: "local" },
  sshOptions: FakeSshOptions = {},
  extensions: AppOptions["extensions"] = false,
): Promise<Env> {
  const ssh = fakeSsh(sshOptions)
  const local = realpathSync(tempDir("vstui-app-local-"))
  writeFileSync(join(local, "local.txt"), "on this machine\n")
  const remote = join(ssh.home, "proj")
  mkdirSync(remote)
  writeFileSync(join(remote, "hello.txt"), "hi there\n")
  const config = tempDir("vstui-app-config-")
  const sshConfig = join(config, "ssh_config")
  writeFileSync(sshConfig, "Host box\n  HostName box.example\n")
  // Workspace Trust off: these tests are not about its prompt.
  const settings = { "remote.SSH.path": ssh.path, "remote.SSH.configFile": sshConfig, "security.workspace.trust.enabled": false }
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings))
  const t = await createTestRenderer({ ...SIZE, exitOnCtrlC: false })
  const e: Env = { t, ssh, local, remote, config, quits: 0, app: undefined as never }
  e.app = new App(t.renderer, {
    serverBinary: SERVER,
    localFolder: local,
    logDir: tempDir("vstui-app-logs-"),
    env: { VSTUI_CONFIG_DIR: config, HOME: tempDir("vstui-app-home-") },
    onQuit: () => void e.quits++,
    clipboard: { write: () => {} },
    extensions,
    argvFile: join(config, "argv.json"),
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

/** Signals a server or host and every process of its group: a server
 * behind the fake ssh is a child of the shell that ssh runs where that
 * shell does not exec its last command (dash, /bin/sh on Debian/Ubuntu). */
const signal = (pid: number, name: NodeJS.Signals) => killGroup(pid, name)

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
  test("project picker switches folders, restores independent drafts and persists its icon", async () => {
    const { t, app, local, config } = await setup()
    const other = realpathSync(tempDir("vstui-secondary-"))
    const projectMenu = async () => {
      t.mockInput.pressTab()
      await shows(t, "Ctrl+U")
      await t.mockInput.typeText("Projects")
      t.mockInput.pressEnter()
      await shows(t, "Open Folder")
    }
    await shows(t, "What would you like")
    await t.mockInput.typeText("first folder draft")
    await projectMenu()
    t.mockInput.pressEnter()
    await shows(t, "Project Icon")
    t.mockInput.pressEnter()
    await shows(t, "Custom")
    t.mockInput.pressEnter()
    await shows(t, "Enter to confirm")
    await t.mockInput.typeText("CAT")
    t.mockInput.pressEnter()
    await shows(t, "Open Folder")
    expect(JSON.parse(readFileSync(join(config, "projects.json"), "utf8"))[0].icon).toBe("CAT")
    await t.mockInput.typeText("Open Folder")
    t.mockInput.pressEnter()
    await shows(t, "Enter to confirm")
    await t.mockInput.typeText(other)
    t.mockInput.pressEnter()
    const next = await until(t, f => app.current?.root === other && f.includes("What would you like"), "other project")
    expect(next).not.toContain("first folder draft")
    await t.mockInput.typeText("another draft")
    await projectMenu()
    await t.mockInput.typeText("CAT")
    t.mockInput.pressEnter()
    const back = await until(t, f => app.current?.root === local && f.includes("first folder draft"), "original draft")
    expect(back).toContain("CAT")
    expect(back).not.toContain("another draft")
    await app.switchTo({ kind: "local", path: other })
    expect(await shows(t, "another draft")).not.toContain("first folder draft")
  })

  test("a local --diff opens a comparison in the modified file's folder", async () => {
    const dir = realpathSync(tempDir("vstui-app-compare-"))
    const original = join(dir, "first.txt")
    const path = join(dir, "after", "second.txt")
    mkdirSync(dirname(path))
    writeFileSync(original, "old line")
    writeFileSync(path, "new line")
    const { app, t } = await setup({ kind: "local", original, path })
    await until(t, f => f.includes("old line") && f.includes("new line"), "both files")
    expect(app.current?.root).toBe(dirname(path))
    t.mockInput.pressEnter()
    await until(t, f => f.includes("new line") && !f.includes("old line"), "the modified file")
  })

  test("connect to a host, edit and save a remote file, then close the connection", async () => {
    const { t, remote, config } = await setup()
    await shows(t, "vstui-app-local-")
    await connect(t, "~/proj")
    let frame = await shows(t, "SSH: box")
    expect(frame).toContain("proj")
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
    frame = await shows(t, "vstui-app-local-")
    expect(frame).not.toContain("SSH: box")
    expect(frame).not.toContain("hello.txt")
  })

  test("unsaved changes in the remote window are saved before closing the connection", async () => {
    const { t, remote } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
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
    await shows(t, "vstui-app-local-")
    expect(readFileSync(join(remote, "hello.txt"), "utf8")).toBe("!hi there\n")
  })

  test("Configure Display Language in a remote window restarts on the same host and folder, with its tabs", async () => {
    const { t, app, ssh, remote, config } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("hello")
    await shows(t, "hello.txt")
    t.mockInput.pressEnter()
    await shows(t, "hi there")
    const connections = ssh.calls().length
    await palette(t, "Configure Display Language")
    await shows(t, "한국어 (ko)")
    await t.mockInput.typeText("ko")
    await until(t, (f) => f.includes("한국어 (ko)") && !f.includes("English (en)"), "Korean selected")
    t.mockInput.pressEnter()
    await shows(t, "vstui needs to restart")
    t.mockInput.pressEnter()
    const korean = JSON.parse(readFileSync(join(import.meta.dir, "../l10n/bundle.l10n.ko.json"), "utf8")) as Record<string, string>
    await until(t, (f) => f.includes(korean["Explorer"]!.toUpperCase()) && f.includes("hi there") && f.includes("SSH: box"), "the Korean remote window")
    expect(currentLocale()).toBe("ko")
    expect(app.current!.target).toEqual({ kind: "remote", host: "box", path: remote })
    // A new connection, as VS Code reloads a remote window.
    expect(ssh.calls().length).toBeGreaterThan(connections)
    expect(JSON.parse(readFileSync(join(config, "argv.json"), "utf8"))).toEqual({ locale: "ko" })
  })

  test("closing the connection returns to the folder vstui opened", async () => {
    const sub = realpathSync(tempDir("vstui-app-sub-"))
    writeFileSync(join(sub, "opened.txt"), "x\n")
    const { t } = await setup({ kind: "local", path: sub })
    await shows(t, "vstui-app-sub-")
    await connect(t, "~/proj")
    await shows(t, "SSH: box")
    await palette(t, "Remote: Close Remote Connection")
    const frame = await until(t, (f) => f.includes("vstui-app-sub-") && !f.includes("SSH: box"), "the opened folder")
    expect(frame).not.toContain("local.txt")
  })

  test("a failed connection leaves a working local window with ssh's error", async () => {
    const { t } = await setup({ kind: "local" }, { before: "echo 'box: Permission denied (publickey).' >&2; exit 255" })
    await shows(t, "vstui-app-local-")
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
    const frame = await until(t, (f) => f.includes("vstui-app-local-") && f.includes("Plan9 mips"), "the local folder and the error")
    expect(frame).not.toContain("SSH: box")
  })

  test("a dropped connection offers to reconnect, and Enter does", async () => {
    const { t, app, remote } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    app.current!.server.kill()
    await shows(t, "Disconnected from box")
    await shows(t, "Reconnect")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("SSH: box") && !f.includes("Disconnected"), "the folder again")
    expect(t.captureCharFrame()).toContain("SSH: box")
    expect(app.current!.target).toEqual({ kind: "remote", host: "box", path: remote })
  })

  test("edits typed while connecting are asked about before the window closes: Cancel keeps them", async () => {
    const { t, local, app, ssh } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "vstui-app-local-")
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
    await shows(t, "vstui-app-local-")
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
    await shows(t, "vstui-app-local-")
    await connect(t, "~/proj")
    await shows(t, "Connecting to box…")
    await connect(t, "~/proj")
    await shows(t, "Already connecting to box…")
    await shows(t, "SSH: box")
  })

  test("a remote start shows the local window with the progress; Ctrl+Q works while connecting", async () => {
    const e = await setup({ kind: "remote", host: "box", path: "~/proj" }, { before: "sleep 10" })
    await until(e.t, (f) => f.includes("vstui-app-local-") && f.includes("Connecting to box…"), "the local window and the progress")
    const started = Date.now()
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit", 8000)
    // Waiting for the connection would take 10 s.
    expect(Date.now() - started).toBeLessThan(5000)
  })

  test("Quit works when the remote server stops answering", async () => {
    const e = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(e.t, "SSH: box")
    const pid = e.app.current!.server.pid
    signal(pid, "SIGSTOP")
    try {
      const answered = await Promise.race([e.app.current!.server.client.call("settings/get", {}).then(() => true), Bun.sleep(300).then(() => false)])
      expect(answered).toBe(false)
      e.t.mockInput.pressKey("p", { ctrl: true })
      await e.t.mockInput.typeText("hello")
      await Bun.sleep(STALL_MS + 200)
      e.t.mockInput.pressKey("q", { ctrl: true })
      await until(e.t, () => e.quits === 1, "a quit", 20_000)
    } finally {
      signal(pid, "SIGKILL")
    }
  })

  test("Ctrl+Q quits once and stops the servers", async () => {
    const e = await setup()
    await shows(e.t, "vstui-app-local-")
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
    expect(e.app.current).toBeNull()
  })

  test("terminate (the terminal went away) stops the servers without asking about unsaved changes, and quits no window", async () => {
    const e = await setup()
    await shows(e.t, "vstui-app-local-")
    const server = e.app.current!.server
    e.t.mockInput.pressKey("p", { ctrl: true })
    await e.t.mockInput.typeText("local")
    await shows(e.t, "local.txt")
    e.t.mockInput.pressEnter()
    await shows(e.t, "on this machine")
    await e.t.mockInput.typeText("unsaved ")
    await shows(e.t, "unsaved on this machine")
    await e.app.terminate(2000)
    expect(e.app.current).toBeNull()
    expect(readFileSync(join(e.local, "local.txt"), "utf8")).toBe("on this machine\n")
    expect(await Promise.race([server.exited.then(() => true), Bun.sleep(5000).then(() => false)])).toBe(true)
    // main.ts exits by itself: onQuit is the Quit of a window.
    expect(e.quits).toBe(0)
  })

  describe("command history", () => {
    const HISTORY = "command-history.json"
    /** The command history files under `dir`, at any depth. */
    const historyFiles = (dir: string) => readdirSync(dir, { recursive: true }).filter((p) => String(p).endsWith(HISTORY))
    /** This machine's command history, once it starts with `first`. */
    async function localHistory(config: string, first: string): Promise<string[]> {
      const deadline = Date.now() + 15_000
      let list: string[] = []
      while (Date.now() < deadline) {
        if (existsSync(join(config, HISTORY))) list = JSON.parse(readFileSync(join(config, HISTORY), "utf8")) as string[]
        if (list[0] === first) return list
        await Bun.sleep(20)
      }
      throw new Error(`the command history never started with ${first}: ${JSON.stringify(list)}`)
    }
    /** The palette's first rows, once it shows `first` with "recently used". */
    async function recentRows(t: TestRendererSetup, first: string): Promise<string[]> {
      t.mockInput.pressKey("F1")
      const frame = await until(t, (f) => /recently used/.test(f.split("\n")[2] ?? "") && f.split("\n")[2]!.includes(first), "recently used")
      const rows = frame.split("\n")
      t.mockInput.pressEscape()
      return rows
    }

    test("a remote window's palette commands go to this machine's history, never the remote host's", async () => {
      const { t, ssh, config } = await setup()
      await shows(t, "vstui-app-local-")
      await connect(t, "~/proj")
      await shows(t, "SSH: box")
      await palette(t, "File: Save All")
      const list = await localHistory(config, "workbench.action.files.saveAll")
      expect(list).toEqual(["workbench.action.files.saveAll", "opensshremotes.openEmptyWindowInCurrentWindow"])
      const rows = await recentRows(t, "File: Save All")
      expect(rows[3]).toContain("Remote-SSH: Connect to Host...")
      expect(historyFiles(ssh.home)).toEqual([])
    })

    test("a remote window keeps the history this machine's user settings set, not the remote host's", async () => {
      const { t, ssh, config } = await setup()
      await shows(t, "vstui-app-local-")
      const ids = ["workbench.action.quickOpen", "workbench.action.toggleSidebarVisibility", "workbench.action.showCommands"]
      writeFileSync(join(config, HISTORY), JSON.stringify(ids))
      const settings = JSON.parse(readFileSync(join(config, "settings.json"), "utf8")) as Record<string, unknown>
      writeFileSync(join(config, "settings.json"), JSON.stringify({ ...settings, "workbench.commandPalette.history": 2 }))
      // The remote host's user settings turn the history off: that is not this machine's.
      mkdirSync(join(ssh.home, ".config/vstui"), { recursive: true })
      writeFileSync(join(ssh.home, ".config/vstui/settings.json"), JSON.stringify({ "workbench.commandPalette.history": 0 }))
      await connect(t, "~/proj")
      await shows(t, "SSH: box")
      await palette(t, "File: Save All")
      const list = await localHistory(config, "workbench.action.files.saveAll")
      expect(list).toEqual(["workbench.action.files.saveAll", "opensshremotes.openEmptyWindowInCurrentWindow"])
      await recentRows(t, "File: Save All")
      expect(historyFiles(ssh.home)).toEqual([])
    })
  })

  describe("extensions", () => {
    /** An installed extension whose command reads hello.txt through `workspace.fs`;
     * its `deactivate` writes a line to a file on this machine. */
    function probe(): { dir: string; log: string; hosts: HostConnection[]; options: AppOptions["extensions"] } {
      const dir = tempDir("vstui-app-extensions-")
      const log = join(dir, "deactivated.log")
      writeExtension(dir, {
        name: "probe",
        manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "probe.run", title: "Run", category: "Probe" }] } },
        main: `const vscode = require("vscode")
exports.activate = () => {
  vscode.window.showInformationMessage("probe ready")
  vscode.commands.registerCommand("probe.run", async () => {
    const root = vscode.workspace.workspaceFolders[0].uri
    const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "hello.txt")))
    vscode.window.showInformationMessage("probe got " + root.path.split("/").pop() + ": " + text.trim())
  })
}
exports.deactivate = () => require("fs").appendFileSync(${JSON.stringify(log)}, "bye\\n")`,
      })
      const hosts: HostConnection[] = []
      const launch = processLauncher(join(dir, "host.log"))
      const launcher = () => {
        const host = launch()
        hosts.push(host)
        return host
      }
      return { dir, log, hosts, options: { dir, launcher } }
    }

    const ended = (host: HostConnection, ms = 8000) => Promise.race([host.exited.then(() => true), Bun.sleep(ms).then(() => false)])

    test("a remote window runs its own host, whose calls go to the remote server; switching and quitting stop the hosts", async () => {
      const p = probe()
      const e = await setup({ kind: "local" }, {}, p.options)
      await shows(e.t, "probe ready")
      expect(p.hosts.length).toBe(1)
      await connect(e.t, "~/proj")
      await shows(e.t, "SSH: box")
      expect(await ended(p.hosts[0]!)).toBe(true)
      expect(readFileSync(p.log, "utf8")).toBe("bye\n")
      await until(e.t, () => p.hosts.length === 2, "a host for the remote window")
      // The new window's host has loaded the extension.
      await shows(e.t, "probe ready")
      await palette(e.t, "Probe: Run")
      await shows(e.t, "probe got proj: hi there")
      e.t.mockInput.pressKey("q", { ctrl: true })
      await until(e.t, () => e.quits === 1, "a quit")
      expect(await ended(p.hosts[1]!)).toBe(true)
      expect(readFileSync(p.log, "utf8")).toBe("bye\nbye\n")
    })

    test("Ctrl+Q while the remote server hangs also stops the extension host", async () => {
      const p = probe()
      const e = await setup({ kind: "remote", host: "box", path: "~/proj" }, {}, p.options)
      await shows(e.t, "SSH: box")
      await until(e.t, () => p.hosts.length === 2, "the remote window's host")
      await shows(e.t, "probe ready")
      const pid = e.app.current!.server.pid
      signal(pid, "SIGSTOP")
      try {
        e.t.mockInput.pressKey("p", { ctrl: true })
        await e.t.mockInput.typeText("hello")
        await Bun.sleep(STALL_MS + 200)
        e.t.mockInput.pressKey("q", { ctrl: true })
        await until(e.t, () => e.quits === 1, "a quit", 20_000)
        for (const host of p.hosts) expect(await ended(host)).toBe(true)
      } finally {
        signal(pid, "SIGKILL")
      }
    })

    test("terminate kills a server and an extension host that hang once the grace time is over", async () => {
      const p = probe()
      const e = await setup({ kind: "local" }, {}, p.options)
      await shows(e.t, "probe ready")
      const server = e.app.current!.server
      // Hung: neither answers `shutdown` nor reads its closed stdin.
      signal(server.pid, "SIGSTOP")
      signal(p.hosts[0]!.pid!, "SIGSTOP")
      const start = Date.now()
      await e.app.terminate(500)
      // Waiting for the hung processes would take 3 s and more.
      expect(Date.now() - start).toBeLessThan(2500)
      expect(await Promise.race([server.exited.then(() => true), Bun.sleep(5000).then(() => false)])).toBe(true)
      expect(await ended(p.hosts[0]!, 5000)).toBe(true)
    })
  })
})
