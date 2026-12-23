// The app's window lifecycle: local and remote windows in one terminal, with
// the real server binary and a fake ssh.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { App, type AppOptions } from "../src/app"
import { Conversations } from "../src/agent-workspace"
import { ChatHistory } from "../src/chat-history"
import { Projects } from "../src/projects"
import { SavedLayouts } from "../src/saved-layouts"
import { killGroup } from "../src/rpc"
import { processLauncher, type HostConnection } from "../src/extensions/client"
import { currentLocale, setMessages } from "../src/l10n"
import { currentTheme } from "../src/theme"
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
  userSettings: Record<string, unknown> = {},
  update?: AppOptions["update"],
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
  const settings = { ...userSettings, "remote.SSH.path": ssh.path, "remote.SSH.configFile": sshConfig, "security.workspace.trust.enabled": false }
  writeFileSync(join(config, "settings.json"), JSON.stringify(settings))
  const t = await createTestRenderer({ ...SIZE, exitOnCtrlC: false })
  const e: Env = { t, ssh, local, remote, config, quits: 0, app: undefined as never }
  e.app = new App(t.renderer, {
    serverBinary: SERVER,
    releaseRequest: async () => new Response(null, { status: 503 }),
    update,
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

test("the installed app starts one background check and cancels it at quit", async () => {
  const requests: AbortSignal[] = []
  const { app } = await setup(undefined, {}, false, {}, signal => {
    requests.push(signal)
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.aborted).toBe(false)
  await app.quit()
  expect(requests[0]?.aborted).toBe(true)
})

test("a saved opt-out suppresses the startup request", async () => {
  let requests = 0
  await setup(undefined, {}, false, { "update.auto": false }, async () => {
    requests++
    return { kind: "current" }
  })
  expect(requests).toBe(0)
})

test("a release that could not be installed waits in the footer until a click installs it", async () => {
  let tries = 0
  const { t } = await setup(undefined, {}, false, {}, async (_, found) => {
    await Bun.sleep(1)
    found?.("9.9.9")
    if (++tries === 1) throw new Error("read-only folder")
    return { kind: "updated", version: "9.9.9" }
  })
  const label = "↑ vstui 9.9.9 · Update Now"
  const frame = await shows(t, label)
  expect(frame).not.toContain("read-only folder")
  const rows = frame.split("\n")
  const y = rows.findIndex(row => row.includes(label))
  await t.mockMouse.click(rows[y]!.indexOf(label), y)
  expect(await shows(t, "Installed vstui 9.9.9. Restart vstui to use it.")).toContain("↻ vstui 9.9.9 · Restart")
  expect(tries).toBe(2)
})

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

async function chatMenu(t: TestRendererSetup, label: string): Promise<void> {
  t.mockInput.pressTab()
  await shows(t, "Ctrl+U")
  await t.mockInput.typeText(label)
  t.mockInput.pressEnter()
}

function savedTheme(config: string): string | undefined {
  const json = readFileSync(join(config, "settings.json"), "utf8")
  // Polling may coincide with the server opening the file for writing.
  return json ? JSON.parse(json)["workbench.colorTheme"] : undefined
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
  test("the project tree opens a selected chat from history, then from a retained session", async () => {
    const { app, t, config, local } = await setup()
    const other = realpathSync(tempDir("vstui-saved-"))
    const settings = join(config, "settings.json")
    const projects = new Projects(settings)
    projects.visit(other)
    projects.rename(other, "Other project")
    projects.visit(local)
    const history = new ChatHistory(settings, other)
    const sessions = new Conversations()
    sessions.active.customTitle = "Older topic"
    sessions.active.input.set("older saved draft")
    sessions.start()
    sessions.active.customTitle = "Latest topic"
    sessions.active.input.set("newer saved draft")
    history.track(sessions)
    history.flush()
    const click = async (text: string) => {
      const lines = (await shows(t, text)).split("\n")
      const y = lines.findIndex(line => line.includes(text))
      await t.mockMouse.click(lines[y]!.indexOf(text), y)
    }
    await shows(t, "What would you like")
    t.mockInput.pressKey("b", { ctrl: true })
    await shows(t, "Other project")
    await click("▸")
    expect(await shows(t, "Older topic")).not.toContain("older saved draft")
    await click("Older topic")
    const frame = await until(t, f => app.current?.root === other && f.includes("older saved draft"), "selected history chat")
    expect(frame).not.toContain("newer saved draft")
    expect(frame).toContain("Projects")
    await app.switchTo({ kind: "local", path: local })
    await shows(t, "Other project")
    await click("▸")
    await click("Latest topic")
    await until(t, f => app.current?.root === other && f.includes("newer saved draft"), "selected retained chat")
  })

  test("project rows keep ordered tab slots, restore the selected tab and add to the destination only", async () => {
    const { app, t, config, local } = await setup()
    t.resize(152, 36)
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, frame => !frame.includes("Projects"), "hide tree before adding an external project")
    const other = realpathSync(tempDir("vstui-tabs-"))
    const settings = join(config, "settings.json")
    const projects = new Projects(settings)
    projects.visit(other)
    projects.rename(other, "Rover")
    projects.visit(local)
    projects.rename(local, "Home")
    const store = new SavedLayouts(settings, other)
    const topic = crypto.randomUUID()
    const terminal = crypto.randomUUID()
    const blank = crypto.randomUUID()
    store.saveCurrent({
      tabs: [{ id: blank, provider: "codex" }, { id: terminal, terminal: true, terminalTitle: "Console", provider: "claude" },
        { id: topic, provider: "claude" }],
      active: terminal, tree: { tab: terminal }, details: false, view: "chat",
    })
    const chat = new Conversations()
    chat.restore([{ id: topic, provider: "claude" }], topic, () => undefined)
    chat.active.customTitle = "Topic"
    chat.active.input.set("saved draft")
    const history = new ChatHistory(settings, other)
    history.track(chat)
    history.flush()
    const click = async (title: string, target = title) => {
      const rows = (await shows(t, title)).split("\n")
      const y = rows.findIndex(line => line.includes(title))
      const x = rows[y]!.indexOf(target)
      expect(x).toBeGreaterThanOrEqual(0)
      await t.mockMouse.click(x, y)
    }
    await shows(t, "What would you like")
    await t.mockInput.typeText("home draft")
    t.mockInput.pressKey("b", { ctrl: true })
    await click("Rover", "▸")
    const frame = await shows(t, "Console")
    const consoleRow = frame.split("\n").find(line => line.includes("Console"))!
    expect(consoleRow).toContain("✓")
    expect(frame.indexOf("Console")).toBeLessThan(frame.indexOf("Topic"))
    expect(frame).not.toContain("saved draft")
    expect(frame.split("\n").some(line => line.includes("Console") && line.includes("◫"))).toBe(false)
    await click("Topic")
    await until(t, f => app.current?.root === other && f.includes("saved draft"), "selected topic")
    await click("Home")
    await until(t, f => app.current?.root === local && f.includes("home draft"), "home draft")
    expect(store.current()?.active).toBe(topic)
    await click("Rover")
    const restored = await until(t, f => app.current?.root === other && f.includes("saved draft"), "restored topic")
    expect(restored).toContain("Console")
    expect(restored).not.toContain("home draft")
    await click("Home", "✎")
    await until(t, f => app.current?.root === local && f.includes("What would you like"), "new home chat")
    await t.mockInput.typeText("second home draft")
    await shows(t, "second home draft")
    await click("Rover", "✎")
    await until(t, f => app.current?.root === other && f.includes("What would you like"), "new rover chat")
    await t.mockInput.typeText("second rover draft")
    await shows(t, "second rover draft")
    await click("Home")
    await until(t, f => app.current?.root === local && f.includes("second home draft"), "new home chat restored")
    const saved = store.current()!
    expect(saved.tabs.slice(1).map(tab => tab.id)).toEqual([blank, terminal, topic])
    expect(saved.active).toBe(saved.tabs[0]!.id)
    expect(new SavedLayouts(settings, local).current()?.tabs).toHaveLength(2)
  })

  test("project switching asks before stopping a running shell and cancellation leaves it interactive", async () => {
    const { app, t, config, local } = await setup(undefined, {}, false, {
      "terminal.integrated.shell": "/bin/sh", "terminal.integrated.env": { PS1: "$ ", ENV: null },
    })
    t.resize(126, 36)
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, frame => !frame.includes("Projects"), "hide tree before adding an external project")
    const other = realpathSync(tempDir("vstui-protected-"))
    const projects = new Projects(join(config, "settings.json"))
    projects.visit(other)
    projects.rename(other, "Rover")
    projects.visit(local)
    const click = async (title: string) => {
      const rows = (await shows(t, title)).split("\n")
      const y = rows.findIndex(line => line.includes(title))
      await t.mockMouse.click(rows[y]!.indexOf(title), y)
    }
    await shows(t, "What would you like")
    t.mockInput.pressKey("b", { ctrl: true })
    await shows(t, "Rover")
    const header = (await shows(t, "…")).split("\n")
    const y = header.findIndex(row => row.trimEnd().endsWith("…") && row.includes("+"))
    await t.mockMouse.click(header[y]!.lastIndexOf("…"), y)
    await click("Ctrl+`")
    await shows(t, "1: sh")
    await t.mockInput.typeText("V=72")
    t.mockInput.pressEnter()
    await shows(t, "V=72")
    await click("Rover")
    await shows(t, "Switch projects and stop running terminals?")
    t.mockInput.pressEnter()
    await until(t, f => f.includes("1: sh") && !f.includes("Cancel"), "project switch canceled")
    expect(app.current?.root).toBe(local)
    await t.mockInput.typeText("echo $((V+3))")
    t.mockInput.pressEnter()
    await shows(t, "75")
    await click("Rover")
    await shows(t, "Switch projects and stop running terminals?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, f => app.current?.root === other && f.includes("What would you like") && !f.includes("TERMINAL"), "Rover opens")
  })

  test("the Projects plus opens a filterable folder list and confirms a nested folder without adding a chat", async () => {
    const { app, t, config, local } = await setup()
    const child = join(local, "sample child")
    mkdirSync(join(child, "nested"), { recursive: true })
    await shows(t, "What would you like")
    await t.mockInput.typeText("unchanged")
    t.mockInput.pressKey("b", { ctrl: true })
    const click = async (label: string, target = label) => {
      const rows = (await shows(t, label)).split("\n")
      const y = rows.findIndex(row => row.includes(label))
      const x = rows[y]!.indexOf(target)
      expect(x).toBeGreaterThan(0)
      await t.mockMouse.click(x, y)
    }
    await click("Projects", "+")
    const list = await shows(t, "sample child/")
    expect(list).toContain("Open this folder")
    expect(list).not.toContain("local.txt")
    t.mockInput.pressEscape()
    await until(t, f => f.includes("unchanged") && !f.includes("Open this folder"), "folder picker dismissed")
    await t.mockMouse.moveTo(70, 10)
    await click("Projects", "+")
    await shows(t, "sample child/")
    await t.mockInput.typeText("sample")
    t.mockInput.pressEnter()
    await shows(t, "nested/")
    await click("..")
    await click("sample child/")
    await shows(t, "nested/")
    expect(app.current?.root).toBe(local)
    t.mockInput.pressEnter()
    await until(t, f => app.current?.root === child && f.includes("What would you like") && f.includes("Projects"), "selected directory")
    expect(new Projects(join(config, "settings.json")).list()[0]?.path).toBe(child)
    await app.switchTo({ kind: "local", path: local })
    await shows(t, "unchanged")
    expect(new SavedLayouts(join(config, "settings.json"), local).current()?.tabs).toHaveLength(1)
  })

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
    await shows(t, "Open this folder")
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

  test("opening a source file starts in a read-only preview and closes to chat", async () => {
    const root = realpathSync(tempDir("vstui-preview-"))
    const path = join(root, "bunfig.toml")
    writeFileSync(path, "[test]\n")
    const { t } = await setup({ kind: "local", path })
    const preview = await shows(t, "Read Only")
    expect(preview).toContain("[test]")
    expect(preview).not.toContain("OUTLINE")
    await t.mockInput.typeText("x")
    t.mockInput.pressKey("s", { ctrl: true })
    t.mockInput.pressEscape()
    await shows(t, "What would you like")
    t.mockInput.pressKey("1", { ctrl: true })
    await t.mockInput.typeText("my draft")
    expect(await shows(t, "my draft")).not.toContain("OUTLINE")
    expect(readFileSync(path, "utf8")).toBe("[test]\n")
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

  test("Theme Colors previews a palette, restores on Escape and saves a separate theme on Enter", async () => {
    const { t, config } = await setup()
    const input = t.mockInput
    const directory = join(config, "themes")
    const setting = () => savedTheme(config)
    await shows(t, "What would you like")
    await chatMenu(t, "Theme Presets")
    await shows(t, "Folded Dark")
    await input.typeText("Folded Light")
    input.pressEnter()
    await until(t, () => setting() === "Folded Light", "the folded theme")
    const source = join(directory, "folded-light.json")
    const before = readFileSync(source, "utf8")
    const base = currentTheme()
    const preview = async () => {
      await chatMenu(t, "Theme Colors")
      expect(await shows(t, "Indigo")).toContain("██ ██ ██ ██")
      await input.typeText("Indigo")
      await until(t, () => currentTheme().workspace.accent === "#1d3db1", "Indigo preview")
      expect(currentTheme().appearance).toEqual(base.appearance)
      expect(currentTheme().type).toBe("light")
    }
    await preview()
    input.pressEscape()
    await until(t, () => currentTheme().workspace.accent === base.workspace.accent, "restored colors")
    expect(setting()).toBe("Folded Light")
    expect(readdirSync(directory)).toEqual(["folded-light.json"])
    await preview()
    input.pressEnter()
    await until(t, () => setting() === "Folded Light · Indigo", "the saved palette")
    expect(readFileSync(source, "utf8")).toBe(before)
    const saved = JSON.parse(readFileSync(join(directory, "folded-light-indigo.json"), "utf8"))
    expect(saved.appearance).toEqual(base.appearance)
    expect(saved.colors["vstui.accent"]).toBe("#1d3db1")
    expect(saved.colors["vstui.composer.background"]).not.toBe(base.workspace["composer.background"])
    await preview()
    input.pressEnter()
    await until(t, f => !f.includes("Indigo"), "the picker closed")
    expect(readdirSync(directory)).toHaveLength(2)
  })

  test("Settings offers Gray and saves Black with a pure black workspace in dark mode", async () => {
    const { t, config } = await setup({ kind: "local" }, {}, false, { "workbench.colorTheme": "Default Dark Modern" })
    const input = t.mockInput
    await shows(t, "What would you like")
    await chatMenu(t, "Settings")
    await shows(t, "Color Theme")
    input.pressEnter()
    await shows(t, "Indigo")
    await input.typeText("Gray")
    await until(t, () => currentTheme().workspace["chat.background"] === "#272727", "Gray preview")
    input.pressEscape()
    await until(t, f => !f.includes("Gray") && currentTheme().workspace["chat.background"] !== "#272727", "canceled Gray preview")
    await chatMenu(t, "Theme Colors")
    await shows(t, "Indigo")
    await input.typeText("Black")
    await until(t, () => currentTheme().workspace["chat.background"] === "#000000", "Black preview")
    input.pressEnter()
    await until(t, () => savedTheme(config) === "Dark Modern · Black", "Black saved")
    expect(currentTheme().workspace["header.background"]).toBe("#000000")
  })

  test("rename a chat from the command, tab, sidebar and filtered list without changing the prompt", async () => {
    const trace = join(tempDir("vstui-rename-"), "prompt")
    const { t, app, local } = await setup({ kind: "local" }, {}, false, {
      "agents.provider": "custom",
      "agents.customCommand": ["sh", "-c", 'cat > "$1"; printf "local reply"', "agent", trace],
    })
    const input = t.mockInput
    const editing = () => until(t, f => f.includes("Rename Chat") && !f.includes("/rename"), "the title input")
    const renamed = (title: string) => until(t, f => !f.includes("Rename Chat") && f.split(title).length >= 3, "matching tab and sidebar titles")
    const click = async (frame: string, text: string, last = false) => {
      const lines = frame.split("\n")
      const y = last ? lines.findLastIndex(l => l.includes(text)) : lines.findIndex(l => l.includes(text))
      expect(y).toBeGreaterThanOrEqual(0)
      const line = lines[y]!
      await t.mockMouse.click(Bun.stringWidth(line.slice(0, line.indexOf(text))), y, text === "✎" ? 0 : 2)
      if (text === "✎") return
      // A right click opens the tab's menu; renaming is one of its rows.
      await shows(t, "Close tab")
      await input.typeText("Rename Chat")
      input.pressEnter()
    }

    await shows(t, "sh  ▾")
    await input.typeText("/rename")
    input.pressEnter()
    await editing()
    await input.typeText(" Sprint ")
    input.pressEnter()
    await until(t, f => f.includes("Sprint") && !f.includes("Rename Chat"), "new tab title")
    await input.typeText("real prompt")
    input.pressEnter()
    await shows(t, "local reply")
    expect(readFileSync(trace, "utf8")).not.toContain("Sprint")
    input.pressKey("b", { ctrl: true })
    await click(await renamed("Sprint"), "Sprint")
    await editing()
    await input.typeText("canceled")
    input.pressEscape()
    await click(await renamed("Sprint"), "Sprint", true)
    await editing()
    await input.typeText("   ")
    input.pressEnter()
    await click(await renamed("Sprint"), "Sprint", true)
    await editing()
    await input.typeText("Release")
    input.pressEnter()
    await renamed("Release")

    input.pressKey("r", { ctrl: true })
    await input.typeText("Rel")
    const isMatch = (row: string) => row.includes("Release") && row.lastIndexOf("✎") > row.indexOf("Release")
    const list = await until(t, f => f.split("\n").some(isMatch), "the rename action in the chat list")
    const rows = list.split("\n")
    const y = rows.findIndex(isMatch)
    const row = rows[y]!
    await t.mockMouse.click(Bun.stringWidth(row.slice(0, row.lastIndexOf("✎"))), y)
    await editing()
    await input.typeText("Planning")
    input.pressEnter()
    await renamed("Planning")
    await app.switchTo({ kind: "local", path: realpathSync(tempDir("vstui-other-")) })
    await app.switchTo({ kind: "local", path: local })
    const frame = await shows(t, "local reply")
    expect(frame).toContain("Planning")
    expect(frame).toContain("real prompt")
  })

  test("a saved session resumes from disk, falls back on rejection and keeps the replacement after switching projects", async () => {
    const project = realpathSync(tempDir("vstui-resume-"))
    const cli = join(project, "fixture-claude")
    writeFileSync(cli, `#!/bin/sh
echo "$*" >> calls
n=$(wc -l < calls | tr -d ' ')
cat > "input$n"
case "$n" in
  1) id=old; reply=resumed ;;
  2) echo '{"type":"result","is_error":true,"errors":["No conversation found with session ID: old"]}'; exit 1 ;;
  3) id=new; reply=recovered ;;
  *) id=new; reply=continued ;;
esac
echo "{\\"type\\":\\"system\\",\\"subtype\\":\\"init\\",\\"session_id\\":\\"$id\\"}"
echo "{\\"type\\":\\"assistant\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"text\\",\\"text\\":\\"$reply\\"}]}}"
`, { mode: 0o755 })
    const { t, app, local, config } = await setup(undefined, {}, false, {
      "agents.provider": "claude", "agents.claude.path": cli, "agents.claude.permissionMode": "default",
    })
    const sessions = new Conversations()
    sessions.switchProvider("claude")
    sessions.active.entries.push({ kind: "user", text: "check updates", context: null }, { kind: "agent", text: "run the upgrade" })
    sessions.active.nativeSession = { id: "old", provider: "claude", policy: "mode-default" }
    const history = new ChatHistory(join(config, "settings.json"), project)
    history.track(sessions)
    history.flush()
    const send = async (prompt: string, reply: string) => {
      await app.switchTo({ kind: "local", path: project })
      await shows(t, "Reopened project")
      await t.mockInput.typeText(prompt)
      t.mockInput.pressEnter()
      await shows(t, reply)
      await app.switchTo({ kind: "local", path: local })
    }
    const read = (file: string) => readFileSync(join(project, file), "utf8")
    await send("done", "resumed")
    expect(read("input1")).toBe("done")
    await send("next", "recovered")
    expect(read("input2")).toBe("next")
    expect(read("input3")).toContain("run the upgrade")
    expect(read("input3")).toContain("resumed")
    expect(read("input3").endsWith("\n\nnext")).toBe(true)
    await send("again", "continued")
    expect(read("input4")).toBe("again")
    const calls = read("calls").trim().split("\n")
    expect(calls).toHaveLength(4)
    expect(calls[0]).toContain("--resume old")
    expect(calls[1]).toContain("--resume old")
    expect(calls[2]).not.toContain("--resume")
    expect(calls[3]).toContain("--resume new")
    const reopened = new Conversations()
    history.restore(reopened)
    expect(reopened.active.nativeSession?.id).toBe("new")
    expect(reopened.active.entries.filter(e => e.kind === "user" && e.text === "next")).toHaveLength(1)
  })

  test("a stateless agent gets the restored messages once after every reopen", async () => {
    const trace = join(tempDir("vstui-prompt-"), "input")
    const { t, app, local } = await setup({ kind: "local" }, {}, false, {
      "agents.provider": "custom",
      "agents.customCommand": ["sh", "-c", 'cat > "$1"; printf "local reply"', "agent", trace],
    })
    const input = t.mockInput
    const other = realpathSync(tempDir("vstui-other-"))
    const reopen = async () => {
      await app.switchTo({ kind: "local", path: other })
      await app.switchTo({ kind: "local", path: local })
      await shows(t, "local reply")
    }
    const send = async (prompt: string) => {
      await input.typeText(prompt)
      input.pressEnter()
      await until(t, f => f.includes("local reply") && existsSync(trace) && readFileSync(trace, "utf8").includes(prompt), "the agent's input")
      return readFileSync(trace, "utf8")
    }
    await shows(t, "sh  ▾")
    await send("earlier prompt")
    await reopen()
    const extended = await send("second request")
    expect(extended).toContain("earlier prompt")
    expect(extended).toContain("local reply")
    expect(await send("third request")).not.toMatch(/earlier prompt|local reply|second request/)
    await reopen()
    await chatMenu(t, "Context")
    const usage = await shows(t, "Not reported by CLI")
    expect(usage).not.toMatch(/Restored Messages|Include Active File|Preview Context/)
    input.pressEscape()
    await until(t, f => !f.includes("Not reported by CLI"), "the conversation")
    const continued = await send("continue please")
    expect(continued).toContain("third request")
    expect(continued.endsWith("\n\ncontinue please")).toBe(true)
    expect(await send("last request")).toBe("last request")
  })

  test("the SSH model picker reads the remote catalog and runs its CLI in the remote project", async () => {
    const { t, app, ssh, remote } = await setup(undefined, { before: "unset CODEX_HOME; export SHELL=/bin/false PATH=/usr/bin:/bin" })
    const folder = join(ssh.home, ".config/vstui")
    const tools = join(ssh.home, ".local/bin")
    for (const dir of [folder, tools, join(ssh.home, ".codex")]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(folder, "settings.json"), JSON.stringify({ "agents.codex.path": "fixture-codex" }))
    writeFileSync(join(tools, "fixture-codex"), `#!/bin/sh
cat > prompt.txt
printf '%s\\n' "$@" > args.txt
echo '{"type":"item.completed","item":{"type":"agent_message","text":"remote reply"}}'
`, { mode: 0o755 })
    await app.switchTo({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    await chatMenu(t, "Model Options")
    await shows(t, "Search models and agents")
    await t.mockInput.typeText("Codex")
    await shows(t, "Codex · SSH")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Codex · SSH"), "closed picker")
    writeFileSync(join(ssh.home, ".codex/models_cache.json"), JSON.stringify({ models: [
      { slug: "remote-only", visibility: "list", supported_reasoning_levels: ["low", { effort: "high" }] },
    ] }))
    await chatMenu(t, "Model Options")
    await shows(t, "Search models and agents")
    await t.mockInput.typeText("remote-only")
    await shows(t, "remote-only")
    t.mockInput.pressArrow("right", { shift: true })
    t.mockInput.pressEnter()
    await shows(t, "remote-only Low")
    await t.mockInput.typeText("hello remote")
    t.mockInput.pressEnter()
    await shows(t, "remote reply")
    expect(readFileSync(join(remote, "prompt.txt"), "utf8").trim()).toBe("hello remote")
    const args = readFileSync(join(remote, "args.txt"), "utf8").split("\n")
    expect(args[args.indexOf("--model") + 1]).toBe("remote-only")
    expect(args).toContain('model_reasoning_effort="low"')
  })

  test("legacy SSH servers let the remote Codex CLI choose a model and identify a missing CLI on the host", async () => {
    const { app, ssh, t } = await setup()
    const folder = join(ssh.home, ".config/vstui")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "settings.json"), JSON.stringify({ "agents.codex.path": "/missing/ssh-codex" }))
    await app.switchTo({ kind: "remote", host: "box", path: "~/proj" })
    const client = app.current!.server.client
    const call = client.call.bind(client)
    client.call = ((method: string, params: never) => method === "agents/models"
      ? Promise.reject(new Error("unknown method")) : call(method as never, params)) as typeof client.call
    await chatMenu(t, "Model Options")
    await shows(t, "Search models and agents")
    await t.mockInput.typeText("Codex")
    await shows(t, "Codex · SSH")
    t.mockInput.pressEnter()
    await shows(t, "Codex  ▾")
    await t.mockInput.typeText("try the SSH host")
    t.mockInput.pressEnter()
    await shows(t, "[SSH: box] /missing/ssh-codex was not found")
  })

  test("the Host menu switches between local and SSH without exposing local chat or losing its draft", async () => {
    const { t, app, local, remote } = await setup({ kind: "local" }, {}, false, {
      "agents.provider": "custom",
      "agents.customCommand": ["sh", "-c", "cat >/dev/null; printf 'local-only reply'"],
    })
    const input = t.mockInput
    const hostMenu = async () => {
      await chatMenu(t, "Host")
      const frame = await shows(t, "Remote-SSH")
      expect(frame).toContain("Local Machine")
      return frame
    }
    await shows(t, "sh  ▾")
    await input.typeText("local-only prompt")
    input.pressEnter()
    await shows(t, "local-only reply")
    await input.typeText("local-only draft")
    expect(await hostMenu()).toContain("Active")
    input.pressEnter()
    await until(t, f => f.includes("local-only draft") && !f.includes("Remote-SSH"), "the unchanged local draft")
    expect(await hostMenu()).toContain("Connect to Host...")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Select a host")
    await shows(t, "box")
    input.pressEnter()
    await shows(t, "Folder on box")
    await input.typeText("~/proj")
    input.pressEnter()
    const connected = await until(t, f => app.current?.root === remote && f.includes("SSH: box") && f.includes("What would you like"), "the SSH workspace")
    expect(connected).not.toContain("local-only")
    await input.typeText("remote-only draft")
    await shows(t, "remote-only draft")
    expect(await hostMenu()).toContain("Close Remote Connection")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Connect to Host...")
    input.pressEscape()
    await until(t, f => f.includes("remote-only draft") && !f.includes("Connect to Host..."), "the unchanged remote draft")
    await hostMenu()
    input.pressEnter()
    const back = await until(t, f => app.current?.root === local && f.includes("local-only draft"), "the local conversation")
    expect(back).toContain("local-only prompt")
    expect(back).toContain("local-only reply")
    expect(back).not.toContain("remote-only")
    expect(back).not.toContain("SSH: box")
  })

  test("connect to a host, preview a remote file, then close the connection", async () => {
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
    t.mockInput.pressKey("s", { ctrl: true })
    expect(await shows(t, "Read Only")).not.toContain("oh hi there")
    t.mockInput.pressEscape()
    await shows(t, "What would you like")
    expect(readFileSync(join(remote, "hello.txt"), "utf8")).toBe("hi there\n")
    expect(JSON.parse(readFileSync(join(config, "recent-remotes.json"), "utf8"))).toEqual([{ host: "box", path: remote }])
    await palette(t, "Remote: Close Remote Connection")
    frame = await shows(t, "vstui-app-local-")
    expect(frame).not.toContain("SSH: box")
    expect(frame).not.toContain("hello.txt")
  })

  test("unsaved changes in the remote window are saved before closing the connection", async () => {
    const { app, local, t, remote } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    await editNote(t, remote)
    await t.mockInput.typeText("!")
    await shows(t, "!on this machine")
    const switching = app.switchTo({ kind: "local", path: local })
    await shows(t, "Save changes to 1 file")
    t.mockInput.pressEnter()
    await switching
    await shows(t, "vstui-app-local-")
    expect(readFileSync(join(remote, "note.md"), "utf8")).toBe("!on this machine\n")
  })

  test("Configure Display Language in a remote window restarts on the same host and folder, with its tabs", async () => {
    const { t, app, ssh, remote, config } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("hello")
    await shows(t, "hello.txt")
    t.mockInput.pressEnter()
    await shows(t, "hi there")
    t.mockInput.pressEscape()
    await shows(t, "What would you like")
    await t.mockInput.typeText("preserve this draft")
    const connections = ssh.calls().length
    await palette(t, "Configure Display Language")
    await shows(t, "한국어 (ko)")
    await t.mockInput.typeText("ko")
    await until(t, (f) => f.includes("한국어 (ko)") && !f.includes("English (en)"), "Korean selected")
    t.mockInput.pressEnter()
    await shows(t, "vstui needs to restart")
    t.mockInput.pressEnter()
    await until(t, f => currentLocale() === "ko" && f.includes("preserve this draft") && f.includes("SSH: box"), "the Korean remote window")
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

  test("a dropped connection comes back by itself: the window stays", async () => {
    const { t, app } = await setup({ kind: "remote", host: "box", path: "~/proj" })
    await shows(t, "SSH: box")
    const session = app.current!
    // The network drops: ssh ends, the session on the host goes on.
    signal(session.server.pid, "SIGKILL")
    await shows(t, "Reconnected to box.")
    expect(app.current).toBe(session)
    expect(t.captureCharFrame()).not.toContain("Disconnected")
    expect((await session.server.client.call("fs/list", { path: session.root })).entries.map((e) => e.name)).toContain("hello.txt")
  })

  async function editNote(t: TestRendererSetup, dir: string) {
    writeFileSync(join(dir, "note.md"), "on this machine\n")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("note.md")
    await shows(t, "note.md")
    t.mockInput.pressEnter()
    await shows(t, "on this machine")
    t.mockInput.pressEnter()
    await shows(t, "Preview")
  }

  test("edits typed while connecting are asked about before the window closes: Cancel keeps them", async () => {
    const { t, local, app, ssh } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "vstui-app-local-")
    await editNote(t, local)
    const switching = app.switchTo({ kind: "remote", host: "box", path: "~/proj" })
    await t.mockInput.typeText("zz")
    await shows(t, "zzon this machine")
    await shows(t, "Save changes to 1 file before leaving this window?")
    t.mockInput.pressEscape()
    await switching
    const frame = await until(t, (f) => f.includes("zzon this machine") && !f.includes("Cancel"), "the question closed")
    expect(frame).toContain("zzon this machine")
    expect(frame).not.toContain("SSH: box")
    expect(app.current!.target.kind).toBe("local")
    expect(readFileSync(join(local, "note.md"), "utf8")).toBe("on this machine\n")
    // The new connection's server stopped.
    await until(t, () => !running(ssh.home), "the remote server stopped")
  })

  test("edits typed while connecting: Save All saves them, then the window switches", async () => {
    const { app, t, local } = await setup({ kind: "local" }, { before: "sleep 0.5" })
    await shows(t, "vstui-app-local-")
    await editNote(t, local)
    const switching = app.switchTo({ kind: "remote", host: "box", path: "~/proj" })
    await t.mockInput.typeText("zz")
    await shows(t, "Save changes to 1 file")
    t.mockInput.pressEnter()
    await switching
    await shows(t, "SSH: box")
    expect(readFileSync(join(local, "note.md"), "utf8")).toBe("zzon this machine\n")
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
    await editNote(e.t, e.local)
    await e.t.mockInput.typeText("unsaved ")
    await shows(e.t, "unsaved on this machine")
    await e.app.terminate(2000)
    expect(e.app.current).toBeNull()
    expect(readFileSync(join(e.local, "note.md"), "utf8")).toBe("on this machine\n")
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
      const isFirst = (row: string) => row.includes("recently used") && row.includes(first)
      const frame = await until(t, f => f.split("\n").some(isFirst), "recently used")
      const rows = frame.split("\n")
      t.mockInput.pressEscape()
      return rows.slice(rows.findIndex(isFirst))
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
      expect(rows[1]).toContain("Remote-SSH: Connect to Host...")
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
