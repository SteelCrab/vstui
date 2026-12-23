// End-to-end: the real server binary behind the real UI, on a test terminal.

import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { dirname, join } from "node:path"
import { imageInfo, ImageRenderable, NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import type { AgentsSendParams, RemoteFolder } from "@vstui/protocol"
import { builtinProviders, type BuiltinProvider } from "../src/agent-providers"
import type { LaunchTarget } from "../src/cli"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { color, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"
import { ChatWorker, WorkerGroup } from "../src/worker-group"
import { SavedLayouts } from "../src/saved-layouts"
import { ProviderAccounts } from "../src/provider-accounts"
import { ProviderUpdates } from "../src/provider-updates"
import { width } from "../src/draw"
import { ACTIVITY_WIDTH, iconSet } from "../src/panels"
import type { TaskTerminal, TaskTerminalSpec } from "../src/task-runner"
import { STALL_MS, Workbench, type WorkbenchOptions } from "../src/workbench"
import { inProcess, writeExtension } from "./extension-harness"
import { sampleExtension, vsix } from "./zip-writer"
import { tempDir } from "./temp"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

const FILES = {
  "a.rs": "fn main() {}\nlet x = 1;\n",
  "long.txt": Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n"),
  "notes.txt": "hello\n",
  "src/lib.rs": "pub fn f() {}\n",
}

type Env = {
  root: string
  config: string
  extensionsDir: string
  t: TestRendererSetup
  wb: Workbench
  server: ServerProcess
  quits: number
  copied: string[]
  /** What the window asked to switch to. */
  switches: LaunchTarget[]
  /** How often the window asked to reconnect now. */
  retries: number
}
let env: Env | null = null

type Options = {
  size?: { width: number; height: number }
  home?: boolean
  renderBeforeOpen?: boolean
  kitty?: boolean
  git?: boolean
  /** More files in the workspace. */
  files?: Record<string, string>
  /** The text of the user settings.json. */
  userSettings?: string
  updates?: WorkbenchOptions["updates"]
  providerUpdates?: ProviderUpdates
  usage?: unknown
  themes?: unknown[]
  switchInputSource?: WorkbenchOptions["switchInputSource"]
  readClipboard?: NonNullable<WorkbenchOptions["clipboard"]>["read"]
  writeImage?: (png: Uint8Array) => void | Promise<void>
  readPullRequest?: WorkbenchOptions["readPullRequest"]
  projectChats?: WorkbenchOptions["projectChats"]
  /** The text of the user keybindings.json. */
  keybindings?: string
  /** The workspace folder is trusted (Workspace Trust); the default. */
  trusted?: boolean
  /** Runs an extension host (in this process) on an empty extensions folder. */
  extensions?: boolean
  /** Fills the extensions folder before the window starts. */
  installed?: (extensionsDir: string) => void
  /** The window shows this folder of a remote host. */
  remote?: RemoteFolder
  remoteConfigDir?: string
  maxConcurrentChats?: number
  /** The recent remote folders file. */
  recentRemotes?: RemoteFolder[]
  /** Runs tasks' programs instead of the panel's terminals. */
  taskTerminal?: TaskTerminal
  /** Requests the server never answers; the start is not awaited. */
  hangs?: string[]
  /** Opens a web link from a Markdown preview instead of the system's opener. */
  openExternal?: (url: string) => boolean
}

/** User settings with these fake CLIs, and none that this machine has. A
 * search for a model asks the CLI of every provider. */
function agentPaths(paths: Partial<Record<BuiltinProvider, string>>): string {
  return JSON.stringify(Object.fromEntries(builtinProviders.map(name => [`agents.${name}.path`, paths[name] ?? "/missing/" + name])))
}

/** The start of a fake CLI: its answers to the server's questions for its
 * version and its models. The rest of the script runs for a turn only. */
function listing(provider: "claude" | "codex", models: object[]): string {
  const [version, question, answer] = provider === "codex" ? ["codex-cli 1.2.3", "'debug models'", { models }]
    : ["2.1.354 (Claude Code)", "*--safe-mode*",
      { type: "control_response", response: { subtype: "success", request_id: "models", response: { models } } }]
  return [
    "#!/bin/sh", 'case "$*" in', `--version) echo '${version}'; exit 0 ;;`,
    `${question}) echo '${JSON.stringify(answer)}'; exit 0 ;;`, "*--input-format*) exit 1 ;;", "esac",
  ].join("\n")
}

/** Runs git in `dir`; returns its stdout. */
function gitIn(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`)
  return r.stdout.toString()
}

async function setup(open?: string, options: Options = {}): Promise<Env> {
  const dir = tempDir("vstui-wb-")
  for (const [name, content] of Object.entries({ ...FILES, ...options.files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  if (options.git) {
    gitIn(dir, "init", "-q", "-b", "main")
    for (const [key, value] of [["user.name", "test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) {
      gitIn(dir, "config", key!, value!)
    }
    writeFileSync(join(dir, ".git/info/exclude"), "server.log\n")
    gitIn(dir, "add", "-A")
    gitIn(dir, "commit", "-q", "-m", "init")
  }
  // Never the real user settings: every server gets its own folder.
  const config = tempDir("vstui-config-")
  if (options.userSettings !== undefined) writeFileSync(join(config, "settings.json"), options.userSettings)
  if (options.usage) writeFileSync(join(config, "usage.json"), JSON.stringify(options.usage))
  if (options.themes) {
    mkdirSync(join(config, "themes"))
    options.themes.forEach((theme, i) => writeFileSync(join(config, "themes", i + ".json"), JSON.stringify(theme)))
  }
  if (options.keybindings !== undefined) writeFileSync(join(config, "keybindings.json"), options.keybindings)
  // Tests run language servers without the trust prompt unless they test it.
  if (options.trusted ?? true) writeFileSync(join(config, "trusted-folders.json"), JSON.stringify({ folders: [realpathSync(dir)] }))
  if (options.recentRemotes) writeFileSync(join(config, "recent-remotes.json"), JSON.stringify(options.recentRemotes))
  // Nor the real home folder, where ~/.ssh/config is.
  const home = tempDir("vstui-home-")
  const server = spawnServer(SERVER, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: config, HOME: home })
  const { root, maxConcurrentChats } = await server.client.call("initialize", {})
  // Same as main.ts: Ctrl+C is copy, not exit.
  const t = await createTestRenderer({
    ...(options.size ?? { width: 90, height: 16 }),
    exitOnCtrlC: false,
    kittyKeyboard: options.kitty ?? false,
  })
  if (options.renderBeforeOpen) {
    // Draw after the open request is built but before the server answers,
    // as a real terminal may.
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method === "buffer/open") await t.renderOnce()
      return call(method as never, params)
    }) as typeof server.client.call
  }
  if (options.hangs) {
    const hangs = options.hangs
    const call = server.client.call.bind(server.client)
    server.client.call = ((method: string, params: never) =>
      hangs.includes(method) ? new Promise(() => {}) : call(method as never, params)) as typeof server.client.call
  }
  const extensionsDir = tempDir("vstui-extensions-")
  options.installed?.(extensionsDir)
  const e: Env = { root, config, extensionsDir, t, server, quits: 0, copied: [], switches: [], retries: 0, wb: undefined as never }
  e.wb = new Workbench(t.renderer, server.client, root, {
    onQuit: () => void e.quits++,
    updates: options.updates,
    providerUpdates: options.providerUpdates,
    clipboard: { write: (text) => void e.copied.push(text), writeImage: options.writeImage, read: options.readClipboard },
    onSwitch: (target) => void e.switches.push(target),
    onReconnectNow: () => void e.retries++,
    remote: options.remote ? { ...options.remote, path: root } : null,
    extensions: options.extensions ? { dir: extensionsDir, launcher: inProcess().launcher } : false,
    taskTerminal: options.taskTerminal,
    switchInputSource: options.switchInputSource,
    skillEnv: { HOME: home },
    maxConcurrentChats: options.maxConcurrentChats ?? maxConcurrentChats,
    remoteConfigDir: options.remoteConfigDir,
    readPullRequest: options.readPullRequest,
    projectChats: options.projectChats,
    openExternal: options.openExternal,
  })
  // Editor scenarios start with an explicit empty editor group. Folder launches start in chat.
  const started = e.wb.start(options.home ? open && join(root, open) : {
    home: false, files: [], active: open ? join(root, open) : null,
  })
  if (!options.hangs) await started
  env = e
  return e
}

afterEach(async () => {
  if (!env) return
  env.wb.destroy()
  await env.wb.dispose()
  await env.t.dispose()
  await env.server.stop()
  env = null
})

/** Renders until the screen matches, or fails after 10 s (room for a slow,
 * loaded CI machine; a test that passes does not wait it out). */
async function until(t: TestRendererSetup, pred: (frame: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + 10_000
  let frame = ""
  while (Date.now() < deadline) {
    await t.renderOnce()
    frame = t.captureCharFrame()
    if (pred(frame)) return frame
    await Bun.sleep(5)
  }
  throw new Error(`screen never showed ${what}:\n${frame}`)
}

const shows = (t: TestRendererSetup, text: string) => until(t, (f) => f.includes(text), JSON.stringify(text))

/** Screen position of the first occurrence of `text`. */
/** Selects Advanced Settings, the last row of the last section, on a
 * settings card with or without its sidebar. */
function selectAdvanced(t: TestRendererSetup): void {
  t.mockInput.pressArrow("left")
  t.mockInput.pressKey("END")
  t.mockInput.pressArrow("right")
  t.mockInput.pressKey("END")
}

function locate(frame: string, text: string): { x: number; y: number } {
  const rows = frame.split("\n")
  const y = rows.findIndex((r) => r.includes(text))
  if (y < 0) throw new Error(`${text} not on screen`)
  return { x: rows[y]!.indexOf(text), y }
}

function headerRow(frame: string) {
  return frame.split("\n").findIndex(row => row.includes("+") && row.trimEnd().endsWith("…"))
}

async function openTabMenu(t: TestRendererSetup) {
  const frame = await until(t, f => headerRow(f) !== -1, "tab menu button")
  const y = headerRow(frame)
  const row = frame.split("\n")[y]!
  await t.mockMouse.click(width(row.slice(0, row.lastIndexOf("…"))), y)
  return shows(t, "Close tab")
}

/** Click a row of the tab menu. "Terminal" is the row with its shortcut,
 * not the panes listed as "Terminal · 1: sh". */
async function tabAction(t: TestRendererSetup, label: string) {
  const frame = await openTabMenu(t)
  const rows = frame.split("\n")
  const y = rows.findIndex(row => row.includes(label) && (label !== "Terminal" || row.includes("Ctrl+`")))
  if (y < 0) throw new Error(`${label} not in the tab menu:\n${frame}`)
  await t.mockMouse.click(width(rows[y]!.slice(0, rows[y]!.indexOf(label))), y)
}

/** The background color of the cell where `text` starts, as `#rrggbb`. */
function bgOf(t: TestRendererSetup, text: string): string {
  const at = locate(t.captureCharFrame(), text)
  let x = 0
  for (const span of t.captureSpans().lines[at.y]!.spans) {
    if (at.x < x + span.width) {
      const [r, g, b] = span.bg.toInts()
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`
    }
    x += span.width
  }
  throw new Error(`${text} not on screen`)
}

describe("workbench", () => {
  test("shows the explorer, the open file, the cursor position and the language", async () => {
    const { t } = await setup("a.rs")
    const frame = await shows(t, "fn main() {}")
    expect(frame).toContain("EXPLORER")
    expect(frame).toContain("notes.txt")
    expect(frame).toContain("Ln 1, Col 1")
    expect(frame).toContain("Rust")
  })

  test("typing edits the buffer and Ctrl+S saves it", async () => {
    const { t, root } = await setup("a.rs")
    await shows(t, "fn main")
    await t.mockInput.typeText("// ")
    await shows(t, "// fn main() {}")
    await shows(t, "●")
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Saved")
    expect(readFileSync(join(root, "a.rs"), "utf8")).toBe("// fn main() {}\nlet x = 1;\n")
  })

  test("explorer opens a file with the keyboard", async () => {
    const { t } = await setup()
    await shows(t, "notes.txt")
    t.mockInput.pressKey("e", { ctrl: true })
    for (let i = 0; i < 3; i++) t.mockInput.pressArrow("down") // src, a.rs, long.txt, notes.txt
    t.mockInput.pressEnter()
    await shows(t, "hello")
    expect(await shows(t, "Ln 1, Col 1")).toContain("notes.txt")
  })

  test("explorer expands a folder and opens a file with the mouse", async () => {
    const { t } = await setup()
    const frame = await shows(t, "src")
    const folder = locate(frame, "src")
    await t.mockMouse.click(folder.x, folder.y)
    const expanded = await shows(t, "lib.rs")
    const file = locate(expanded, "lib.rs")
    await t.mockMouse.click(file.x, file.y)
    await shows(t, "pub fn f() {}")
  })

  test("clicking in the editor moves the cursor", async () => {
    const { t } = await setup("a.rs")
    const frame = await shows(t, "let x = 1;")
    const at = locate(frame, "let x = 1;")
    await t.mockMouse.click(at.x + 4, at.y)
    await shows(t, "Ln 2, Col 5")
  })

  test("paste inserts text at the cursor", async () => {
    const { t } = await setup("notes.txt")
    await shows(t, "hello")
    await t.mockInput.pasteBracketedText("one\ntwo ")
    await shows(t, "two hello")
  })

  test("closing a tab with unsaved changes needs a second Ctrl+W", async () => {
    const { t } = await setup("notes.txt")
    await shows(t, "hello")
    await t.mockInput.typeText("x")
    await shows(t, "xhello")
    t.mockInput.pressKey("w", { ctrl: true })
    await shows(t, "Unsaved changes")
    expect(t.captureCharFrame()).toContain("xhello")
    t.mockInput.pressKey("w", { ctrl: true })
    await until(t, (f) => !f.includes("xhello"), "the tab closed")
  })

  test("Ctrl+Q quits when nothing is unsaved", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
  })

  test("Ctrl+Q with unsaved changes asks first", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    await e.t.mockInput.typeText("x")
    await shows(e.t, "xhello")
    e.t.mockInput.pressKey("q", { ctrl: true })
    await shows(e.t, "Unsaved changes")
    expect(e.quits).toBe(0)
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
  })

  /** Makes every later request to the server hang, as a server that stopped answering. */
  function hang(server: ServerProcess): void {
    server.client.call = (() => new Promise(() => {})) as typeof server.client.call
  }

  test("Ctrl+Q quits while a request hangs, without waiting for it", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    hang(e.server)
    e.t.mockInput.pressKey("p", { ctrl: true })
    await e.t.mockInput.typeText("a")
    await Bun.sleep(STALL_MS + 200)
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
  })

  test("Ctrl+Q while a request hangs asks once when changes are unsaved", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    await e.t.mockInput.typeText("x")
    await shows(e.t, "xhello")
    hang(e.server)
    await e.t.mockInput.typeText("y")
    await Bun.sleep(STALL_MS + 200)
    e.t.mockInput.pressKey("q", { ctrl: true })
    await shows(e.t, "not answering")
    expect(e.quits).toBe(0)
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
  })

  test("the first file fills a window taller than the default size", async () => {
    const { t } = await setup("long.txt", { size: { width: 90, height: 40 }, renderBeforeOpen: true })
    // 40 rows minus the tab bar, the breadcrumbs and the status bar.
    await shows(t, "line 37")
  })

  test("Ctrl+Q right after typing still sees the unsaved change", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    e.t.mockInput.pressKey("x")
    e.t.mockInput.pressKey("q", { ctrl: true })
    await shows(e.t, "Unsaved changes")
    expect(e.quits).toBe(0)
  })

  test("any key between two Ctrl+Q presses cancels the question", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    e.t.mockInput.pressKey("x") // keeps the server busy while Ctrl+Q arrives
    e.t.mockInput.pressKey("q", { ctrl: true })
    e.t.mockInput.pressKey("y")
    await shows(e.t, "xyhello")
    e.t.mockInput.pressKey("q", { ctrl: true })
    e.t.mockInput.pressKey("z")
    await shows(e.t, "xyzhello")
    expect(e.quits).toBe(0)
  })

  test("Ctrl+C then Ctrl+V duplicates the line", async () => {
    const e = await setup("notes.txt")
    await shows(e.t, "hello")
    e.t.mockInput.pressKey("c", { ctrl: true })
    e.t.mockInput.pressKey("v", { ctrl: true })
    await until(e.t, (f) => f.split("hello").length === 3, "two hello lines")
    expect(e.copied).toEqual(["hello\n"])
    expect(e.quits).toBe(0)
  })

  test("Ctrl+X cuts the line", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("x", { ctrl: true })
    await until(t, (f) => !f.includes("fn main"), "the first line cut")
    await shows(t, "●")
  })

  test("Ctrl+F counts and steps through matches", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("f", { ctrl: true })
    await t.mockInput.typeText("n")
    await shows(t, "1 of 2")
    t.mockInput.pressEnter()
    await shows(t, "2 of 2")
    t.mockInput.pressArrow("up")
    await shows(t, "1 of 2")
  })

  test("Ctrl+H replaces all matches", async () => {
    const { t } = await setup("a.rs", { kitty: true })
    await shows(t, "let x = 1;")
    t.mockInput.pressKey("h", { ctrl: true })
    await t.mockInput.typeText("x")
    await shows(t, "1 of 1")
    t.mockInput.pressTab()
    await t.mockInput.typeText("y")
    t.mockInput.pressEnter({ meta: true })
    await shows(t, "No results")
    // The bar covers the first lines in this narrow window.
    t.mockInput.pressEscape()
    await shows(t, "let y = 1;")
  })

  test("a bad regex shows an error in the find bar", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("f", { ctrl: true })
    t.mockInput.pressKey("r", { meta: true })
    await t.mockInput.typeText("(")
    await shows(t, "unclosed group")
  })

  test("Escape closes find and returns to the editor", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("f", { ctrl: true })
    await t.mockInput.typeText("let")
    await shows(t, "1 of 1")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("1 of 1"), "the find bar closed")
    await t.mockInput.typeText("z")
    await shows(t, "z x = 1;")
  })

  test("Ctrl+P opens a file by fuzzy name", async () => {
    const { t } = await setup()
    await shows(t, "notes.txt")
    t.mockInput.pressKey("p", { ctrl: true })
    // Enter right after typing must open the match for the whole query.
    await t.mockInput.typeText("lib")
    t.mockInput.pressEnter()
    await shows(t, "pub fn f() {}")
  })

  test("F1 runs a command from the palette", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "EXPLORER")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("toggle sidebar")
    await shows(t, "Toggle Sidebar")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
  })

  test("typing > in quick open lists commands", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText(">undo")
    await shows(t, "Ctrl+Z")
  })

  test("Escape closes the picker", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "fn main")
    t.mockInput.pressKey("p", { ctrl: true })
    await shows(t, "Go to file")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("Go to file"), "the picker closed")
  })

  test("a new file shows in the explorer", async () => {
    const { t, root } = await setup()
    await shows(t, "notes.txt")
    writeFileSync(join(root, "zeta.txt"), "")
    await shows(t, "zeta.txt")
  })

  test("an outside edit reloads a clean file", async () => {
    const { t, root } = await setup("notes.txt")
    await shows(t, "hello")
    writeFileSync(join(root, "notes.txt"), "changed outside\n")
    await shows(t, "changed outside")
  })

  test("an outside edit keeps unsaved changes and warns", async () => {
    const { t, root } = await setup("notes.txt")
    await shows(t, "hello")
    await t.mockInput.typeText("x")
    await shows(t, "xhello")
    writeFileSync(join(root, "notes.txt"), "changed outside\n")
    const frame = await shows(t, "changed on disk")
    expect(frame).toContain("xhello")
  })

  test("a file opened under a second name uses its open tab", async () => {
    const { t, root } = await setup("notes.txt")
    await shows(t, "hello")
    symlinkSync(join(root, "notes.txt"), join(root, "aaa.txt"))
    const frame = await shows(t, "aaa.txt")
    const at = locate(frame, "aaa.txt")
    await t.mockMouse.click(at.x, at.y)
    await t.mockInput.typeText("Z")
    const after = await shows(t, "Zhello")
    const tabRow = after.split("\n")[0]!
    expect(tabRow.split("notes.txt").length - 1).toBe(1)
  })

  test("a terminal without images gets one-cell codicons in the middle row of each tile", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    const frame = await shows(t, "EXPLORER")
    const rows = frame.split("\n")
    expect(rows[1]![2]).toBe("\ueaf0")
    expect(rows[4]![2]).toBe("\uea6d")
    expect(rows[7]![2]).toBe("\uea68")
    // Settings takes the bottom tile, above the status bar.
    expect(rows[21]![2]).toBe("\ueb51")
    expect(rows[1]![0]).toBe("▌")
    // No image drawn in blocks instead.
    expect(frame).not.toContain("█")
  })

  test("with Kitty graphics the icons are images, not glyphs", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "\ueaf0")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const frame = await until(t, (f) => !f.includes("\ueaf0") && !f.includes("\ueb51"), "the glyphs replaced")
    expect(frame.split("\n")[1]![0]).toBe("▌")
    expect(frame).not.toContain("█")
    // The images sit on the lower two rows of each tile, four cells wide;
    // 23 rows fit five views, More (a glyph) and settings.
    const images: ImageRenderable[] = []
    const walk = (node: Renderable) => {
      if (node instanceof ImageRenderable && node.source !== undefined) images.push(node)
      for (const child of node.getChildren()) walk(child as Renderable)
    }
    walk(t.renderer.root)
    expect(images.map((i) => [i.x, i.y, i.width, i.height])).toEqual(
      [1, 4, 7, 10, 13, 21].map((y) => [1, y, 4, 2]),
    )
    expect(frame.split("\n")[16]!.slice(0, 4)).toContain("…")
    // Without Kitty graphics again, the glyphs come back.
    setRendererCapabilities(t.renderer, { kitty_graphics: false })
    await shows(t, "\ueaf0")
  })

  test("an icon image with no room in a short window has no source", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 12 } })
    await shows(t, "\ueaf0")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await until(t, (f) => !f.includes("\ueaf0"), "the glyphs replaced")
    const shown: number[] = []
    const walk = (node: Renderable) => {
      if (node instanceof ImageRenderable && node.source !== undefined) shown.push(node.y)
      for (const child of node.getChildren()) walk(child as Renderable)
    }
    walk(t.renderer.root)
    // 11 rows hold three tiles: explorer, More, then settings at the bottom.
    expect(shown).toEqual([1, 9])
  })

  test("a theme switch bakes the icon images again on the new activity bar background", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await until(t, (f) => !f.includes(""), "the glyphs replaced")
    // Each shown image's top left pixel, which no icon covers, and whether
    // every pixel is opaque: the terminal's own background never shows.
    const backgrounds = () => {
      const found: string[] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable && node.source !== undefined) {
          const raw = (node.source as NativeImage).raw("rgba8")
          const opaque = raw.data.every((v, i) => i % 4 !== 3 || v === 255)
          found.push(`#${[...raw.data.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("")} ${opaque}`)
        }
        for (const child of node.getChildren()) walk(child as Renderable)
      }
      walk(t.renderer.root)
      return found
    }
    expect(backgrounds()).toEqual(Array(6).fill("#181818 true"))
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
    await t.mockInput.typeText("light modern")
    t.mockInput.pressEnter()
    await until(t, () => backgrounds().join() === Array(6).fill("#f8f8f8 true").join(), "the icons on Light Modern's activity bar")
  })

  test("clicking the explorer icon hides and shows the sidebar", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 1)
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
    await t.mockMouse.click(2, 1)
    await shows(t, "EXPLORER")
  })

  test("clicking the search icon shows the search view", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 4)
    await until(t, (f) => f.includes("SEARCH") && !f.includes("EXPLORER"), "the search view")
  })

  test("at 24 rows More holds the views that do not fit: it shows extensions", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    let frame = await shows(t, "EXPLORER")
    // The bar has 23 rows: five views, More in the sixth slot, the gear.
    expect(frame.split("\n")[16]!.slice(0, 4)).toContain("…")
    await t.mockMouse.click(2, 16)
    frame = await shows(t, "Remote Explorer")
    expect(frame).toContain("Extensions")
    await t.mockInput.typeText("ext")
    t.mockInput.pressEnter()
    frame = await shows(t, "INSTALLED  0")
    expect(frame).not.toContain("later stage")
  })

  test("at 20 rows More holds agents, remote and extensions; the gear stays", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 20 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 13)
    const frame = await shows(t, "Remote Explorer")
    expect(frame).toContain("Agents")
    expect(frame).toContain("Extensions")
    t.mockInput.pressEnter()
    await shows(t, "AGENTS")
    await t.mockMouse.click(2, 17)
    await shows(t, "Theme Colors")
  })

  test("the gear opens a settings popup over the current file", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 21)
    const frame = await shows(t, "Theme Colors")
    expect(frame).toContain("Color Theme")
    t.mockInput.pressEscape()
    await until(t, f => f.includes("EXPLORER") && !f.includes("Theme Colors"), "the current file")
  })

  test("Ctrl+Shift+F searches the workspace and opens a match", async () => {
    const { t } = await setup("notes.txt", { kitty: true, size: { width: 90, height: 24 } })
    await shows(t, "hello")
    t.mockInput.pressKey("f", { ctrl: true, shift: true })
    await shows(t, "SEARCH")
    await t.mockInput.typeText("let")
    await shows(t, "1 result in 1 file")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Ln 2, Col 4")
  })

  test("results follow the latest query", async () => {
    const { t } = await setup(undefined, { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 4)
    await shows(t, "SEARCH")
    await t.mockInput.typeText("fn")
    await shows(t, "2 results in 2 files")
    await t.mockInput.typeText(" f")
    await until(t, (f) => f.includes("1 result in 1 file") && f.includes("lib.rs"), "one result in lib.rs")
  })

  test("replace all in files asks first, then replaces", async () => {
    const { t, root } = await setup(undefined, { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 4)
    await shows(t, "SEARCH")
    await t.mockInput.typeText("hello")
    await shows(t, "1 result in 1 file")
    t.mockInput.pressTab()
    await t.mockInput.typeText("bye")
    t.mockInput.pressEnter()
    await shows(t, "Press Enter again")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("hello\n")
    t.mockInput.pressEnter()
    await shows(t, "No results")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("bye\n")
  })

  test("a bad regex shows the error in the search view", async () => {
    const { t } = await setup(undefined, { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 4)
    await shows(t, "SEARCH")
    t.mockInput.pressKey("r", { meta: true })
    await t.mockInput.typeText("(")
    await shows(t, "unclosed group")
  })

  test("after a click on replace all, Enter confirms instead of typing", async () => {
    const { t } = await setup("notes.txt", { size: { width: 90, height: 24 } })
    await shows(t, "hello")
    await t.mockMouse.click(2, 4)
    await shows(t, "SEARCH")
    await t.mockInput.typeText("hello")
    await shows(t, "1 result in 1 file")
    t.mockInput.pressTab()
    await t.mockInput.typeText("bye")
    await t.mockMouse.click(60, 5)
    // The ⇊ button sits after the 16-cell replace field: the activity bar + 1 + 16 + 1.
    await t.mockMouse.click(ACTIVITY_WIDTH + 18, 2)
    await shows(t, "Press Enter again")
    t.mockInput.pressEnter()
    await shows(t, "Replaced 1 match in 1 file")
    await shows(t, "No results")
  })

  test("the wheel scrolls the search results", async () => {
    const { t } = await setup(undefined, { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 4)
    await shows(t, "SEARCH")
    await t.mockInput.typeText("line")
    await shows(t, "60 results in 1 file")
    for (let i = 0; i < 4; i++) await t.mockMouse.scroll(15, 12, "down")
    await until(t, (f) => !f.includes("long.txt"), "the results scrolled")
  })

  test("the wheel scrolls the explorer", async () => {
    const { t } = await setup(undefined, { size: { width: 90, height: 6 } })
    await shows(t, "a.rs")
    await t.mockMouse.scroll(10, 3, "down")
    await until(t, (f) => !f.includes("a.rs"), "the explorer scrolled")
  })

  test("Ctrl+B hides the sidebar", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "EXPLORER")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
  })
})

describe("diff editor", () => {
  const size = { width: 135, height: 26 }

  async function palette(t: TestRendererSetup, title: string) {
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText(title)
    await shows(t, title)
    t.mockInput.pressEnter()
  }

  test("compare with saved includes unsaved edits and closing it keeps the dirty tab", async () => {
    const { t, root } = await setup("notes.txt", { size })
    await t.mockInput.typeText("new ")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("d")
    const frame = await until(t, f => f.includes("Saved") && f.includes("new hello"), "completed comparison with the saved file")
    expect(frame.split("\n").some(l => l.includes("hello") && l.includes("new hello") && l.indexOf("hello") < l.indexOf("new hello"))).toBe(true)
    t.mockInput.pressTab()
    await until(t, f => f.includes("− hello") && f.includes("+ new hello") && !f.split("\n").some(l => l.includes("− hello") && l.includes("+ new hello")), "inline comparison")
    await t.mockInput.typeText("x")
    t.mockInput.pressKey("w", { ctrl: true })
    await until(t, f => !f.includes("Saved") && f.includes("new hello"), "dirty tab")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("hello\n")
    t.mockInput.pressKey("w", { ctrl: true })
    await shows(t, "Unsaved changes")
  })

  test("compare two files, jump between changes and open the modified line", async () => {
    const lines = Array.from({ length: 64 }, (_, i) => "line " + i)
    const { t } = await setup("notes.txt", { size, files: {
      "base.txt": lines.join("\n"), "notes.txt": lines.map((line, i) => i === 2 || i === 51 ? "updated " + i : line).join("\n"),
    } })
    await palette(t, "Compare Active File With")
    await shows(t, "Select a file to compare")
    await t.mockInput.typeText("base")
    t.mockInput.pressEnter()
    await shows(t, "updated 2")
    await shows(t, "1 / 2")
    t.mockInput.pressKey("n")
    await shows(t, "updated 51")
    t.mockInput.pressKey("p")
    await shows(t, "1 / 2")
    t.mockInput.pressKey("n")
    await shows(t, "2 / 2")
    t.mockInput.pressEnter()
    await shows(t, "Ln 52, Col 1")
  })

  test("source control distinguishes the index from the working tree", async () => {
    const { t, root } = await setup(undefined, { size, git: true })
    writeFileSync(join(root, "notes.txt"), "staged version\n")
    gitIn(root, "add", "notes.txt")
    writeFileSync(join(root, "notes.txt"), "working version\n")
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 7)
    const items = (await shows(t, "Staged Changes")).split("\n").map((s, y) => s.includes("notes.txt") ? y : -1).filter(y => y >= 0)
    expect(items.length).toBe(2)
    await t.mockMouse.click(ACTIVITY_WIDTH + 6, items[0]!)
    const staged = await shows(t, "staged version")
    expect(staged).toContain("hello")
    expect(staged).not.toContain("working version")
    await t.mockMouse.click(ACTIVITY_WIDTH + 6, items[1]!)
    const work = await shows(t, "working version")
    expect(work).toContain("staged version")
    expect(work).not.toContain("hello")
    writeFileSync(join(root, "notes.txt"), "refreshed version\n")
    await shows(t, "refreshed version")
  })

  test("restoring a deletion refreshes an open comparison", async () => {
    const { t, root } = await setup(undefined, { size, git: true })
    unlinkSync(join(root, "notes.txt"))
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 7)
    await shows(t, "Changes")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "− hello")
    writeFileSync(join(root, "notes.txt"), "hello\n")
    await shows(t, "No differences")
  })

  test("select a base, swap the files and include whitespace changes on demand", async () => {
    const { t } = await setup("base.txt", { size, files: { "base.txt": "  hello\n" } })
    await palette(t, "Select for Compare")
    await shows(t, "Selected base.txt for comparison.")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("notes.txt")
    t.mockInput.pressEnter()
    await shows(t, "hello")
    await palette(t, "Compare with Selected")
    await shows(t, "No differences")
    await palette(t, "Toggle Ignore Trim Whitespace")
    await shows(t, "−   hello")
    await palette(t, "Swap Sides")
    await shows(t, "+   hello")
  })

  test("a deleted file is readable without bringing it back", async () => {
    const { t, root } = await setup(undefined, { size, git: true })
    gitIn(root, "rm", "notes.txt")
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 7)
    await shows(t, "Staged Changes")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "− hello")
    t.mockInput.pressEnter()
    await shows(t, "notes.txt is deleted.")
    expect(existsSync(join(root, "notes.txt"))).toBe(false)
  })
})

describe("source control", () => {
  const SCM_ICON = { x: 2, y: 7 }
  const tall = { width: 90, height: 24 }
  /** The last line with text: the status bar. */
  const statusLine = (frame: string) => frame.split("\n").findLast((r) => r.trim()) ?? ""
  /** Clicks the source control icon once the first frame has laid it out. */
  async function openScm(t: TestRendererSetup): Promise<void> {
    await shows(t, "EXPLORER")
    await t.mockMouse.click(SCM_ICON.x, SCM_ICON.y)
    await shows(t, "SOURCE CONTROL")
  }

  test("lists changes and stages with Space", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "hello\nworld\n")
    writeFileSync(join(root, "new.txt"), "n\n")
    await openScm(t)
    await until(t, (f) => f.includes("new.txt") && f.includes("notes.txt"), "both changes")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressKey(" ")
    const frame = await shows(t, "Staged Changes")
    const rows = frame.split("\n")
    const staged = rows.findIndex((r) => r.includes("Staged Changes"))
    expect(rows[staged + 1]).toContain("notes.txt")
  })

  test("commit with Enter in the message", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "bye\n")
    await openScm(t)
    await shows(t, "notes.txt")
    t.mockInput.pressArrow("down")
    t.mockInput.pressKey(" ")
    await shows(t, "Staged Changes")
    t.mockInput.pressTab()
    await t.mockInput.typeText("first change")
    t.mockInput.pressEnter()
    await shows(t, "Committed to main.")
    await shows(t, "No changes")
    expect(gitIn(root, "log", "-1", "--format=%s").trim()).toBe("first change")
  })

  test("commit with nothing staged asks to commit all", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "bye\n")
    await openScm(t)
    await shows(t, "notes.txt")
    await t.mockInput.typeText("all of it")
    t.mockInput.pressEnter()
    await shows(t, "No staged changes. Press Enter again to commit all 1 change.")
    t.mockInput.pressEnter()
    await shows(t, "Committed to main.")
    expect(gitIn(root, "log", "-1", "--format=%s").trim()).toBe("all of it")
  })

  test("an empty message is refused", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "bye\n")
    await openScm(t)
    await shows(t, "notes.txt")
    t.mockInput.pressEnter()
    await shows(t, "Type a commit message first.")
  })

  test("discard asks first and restores the file and its buffer", async () => {
    // 80 columns: the question pushes the branch and the cursor position away.
    const { t, root } = await setup("notes.txt", { git: true, size: { width: 80, height: 24 } })
    writeFileSync(join(root, "notes.txt"), "bye\n")
    await shows(t, "bye")
    await openScm(t)
    await until(t, (f) => f.includes("Changes"), "the change")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressBackspace()
    await shows(t, "Press Delete again to discard changes in notes.txt.")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("bye\n")
    t.mockInput.pressBackspace()
    await shows(t, "No changes")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("hello\n")
    await until(t, (f) => f.includes("hello") && !f.includes("bye"), "the buffer reloaded")
  })

  test("a click on discard asks, Delete confirms", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "bye\n")
    await openScm(t)
    const frame = await shows(t, "notes.txt")
    // The file row: discard and stage sit before the letter at the right edge.
    const row = locate(frame, "notes.txt").y
    await t.mockMouse.click(ACTIVITY_WIDTH + 21, row)
    await shows(t, "Press Delete again to discard changes in notes.txt.")
    t.mockInput.pressBackspace()
    await shows(t, "No changes")
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("hello\n")
  })

  test("the gutter marks a changed line", async () => {
    const { t, root } = await setup("notes.txt", { git: true })
    writeFileSync(join(root, "notes.txt"), "hello\nworld\n")
    await shows(t, "2▎ world")
  })

  test("the status bar shows the branch, the badge counts changes, the explorer marks files", async () => {
    const { t, root } = await setup(undefined, { git: true, size: tall })
    await until(t, (f) => statusLine(f).includes("main"), "the branch")
    writeFileSync(join(root, "notes.txt"), "bye\n")
    writeFileSync(join(root, "new.txt"), "n\n")
    const frame = await until(t, (f) => /notes\.txt +M/.test(f) && /new\.txt +U/.test(f), "explorer letters")
    // The source control tile is rows 6 to 8; its badge sits at the right of the icon's bottom row.
    expect(frame.split("\n")[8]![ACTIVITY_WIDTH - 1]).toBe("2")
  })

  test("a folder without a repository offers to initialize one", async () => {
    const { t } = await setup(undefined, { size: tall })
    await openScm(t)
    const frame = await shows(t, "Initialize Repository")
    expect(frame).toContain("No git repository.")
    const button = locate(frame, "Initialize Repository")
    await t.mockMouse.click(button.x, button.y)
    await until(t, (f) => f.includes("Changes") && /a\.rs +U/.test(f), "untracked files")
  })
})

describe("settings", () => {
  const tall = { width: 90, height: 24 }
  const GEAR = { x: 2, y: 21 }

  async function openSettings(t: TestRendererSetup): Promise<void> {
    await t.mockMouse.click(GEAR.x, GEAR.y)
    await shows(t, "Theme Colors")
    selectAdvanced(t)
    await shows(t, "Advanced Settings")
    t.mockInput.pressEnter()
    await shows(t, "Search settings")
  }

  /** Types `query` in the settings search and selects the first setting. */
  async function pick(t: TestRendererSetup, query: string): Promise<void> {
    await t.mockInput.typeText(query)
    await t.renderOnce()
    t.mockInput.pressArrow("down")
  }

  test("toggling a boolean writes the user file", async () => {
    const { t, config } = await setup("a.rs", { size: tall })
    await shows(t, "fn main")
    await openSettings(t)
    await pick(t, "insert spaces")
    t.mockInput.pressKey(" ")
    await shows(t, "✗")
    expect(readFileSync(join(config, "settings.json"), "utf8")).toBe('{\n  "editor.insertSpaces": false\n}\n')
  })

  test("advanced settings can turn automatic updates on and off", async () => {
    const automatic: boolean[] = []
    const updates = { setAutomatic: (enabled: boolean) => automatic.push(enabled), runNow: () => {} }
    const { t } = await setup("a.rs", { size: tall, updates, userSettings: '{"update.auto":false}' })
    await openSettings(t)
    await pick(t, "update.auto")
    await shows(t, "Automatic Updates")
    t.mockInput.pressEnter()
    await until(t, () => automatic.at(-1) === true, "enabled auto updates")
    t.mockInput.pressEnter()
    await until(t, () => automatic.at(-1) === false, "disabled auto updates")
    expect(automatic).toEqual([false, true, false])
  })

  test("broken user settings do not start automatic updates on the fallback default", async () => {
    const automatic: boolean[] = []
    const updates = { setAutomatic: (enabled: boolean) => automatic.push(enabled), runNow: () => {} }
    await setup("a.rs", { size: tall, updates, userSettings: '{"update.auto":' })
    expect(automatic).toEqual([false])
  })

  test("a workspace tab size re-renders the editor", async () => {
    const { t, root } = await setup("tabs.txt", { size: tall, files: { "tabs.txt": "\tx\n" } })
    await until(t, (f) => /1 {6}x/.test(f), "x after a tab of 4")
    await openSettings(t)
    t.mockInput.pressTab()
    await pick(t, "tab size")
    t.mockInput.pressEnter()
    await shows(t, "Value: 4")
    t.mockInput.pressBackspace()
    await t.mockInput.typeText("8")
    t.mockInput.pressEnter()
    t.mockInput.pressEscape()
    await until(t, (f) => /1 {10}x/.test(f), "x after a tab of 8")
    expect(readFileSync(join(root, ".vstui/settings.json"), "utf8")).toBe('{\n  "editor.tabSize": 8\n}\n')
  })

  test("line numbers off hides the numbers", async () => {
    const { t } = await setup("a.rs", { size: tall })
    await until(t, (f) => /1 {2}fn main/.test(f), "numbered lines")
    await openSettings(t)
    await pick(t, "line numbers")
    t.mockInput.pressArrow("right")
    t.mockInput.pressEscape()
    await until(t, (f) => f.includes("fn main() {}") && !/1 {2}fn main/.test(f) && !/2 {2}let x/.test(f), "lines without numbers")
  })

  test("diff decorations off hides change marks", async () => {
    const { t, root } = await setup("notes.txt", { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "hello\nworld\n")
    await shows(t, "2▎ world")
    await openSettings(t)
    await pick(t, "diff decorations")
    t.mockInput.pressEnter()
    t.mockInput.pressEscape()
    await until(t, (f) => f.includes("2  world") && !f.includes("▎ world"), "no change mark")
  })

  test("side bar width widens the sidebar", async () => {
    const { t } = await setup("a.rs", { size: tall })
    const before = locate(await shows(t, "a.rs"), "a.rs").x
    await openSettings(t)
    await pick(t, "side bar")
    t.mockInput.pressEnter()
    await shows(t, "Value: 28")
    t.mockInput.pressBackspace()
    t.mockInput.pressBackspace()
    await t.mockInput.typeText("40")
    t.mockInput.pressEnter()
    t.mockInput.pressEscape()
    await until(t, f => f.includes("a.rs") && locate(f, "a.rs").x === before + 12, "a sidebar 12 columns wider")
  })

  test("a broken settings file shows its errors", async () => {
    const { t } = await setup("a.rs", { size: tall, userSettings: '{ "editor.tabSize": }' })
    await until(t, (f) => (f.split("\n").findLast((r) => r.trim()) ?? "").includes("line 1"), "the error in the status bar")
    await openSettings(t)
    await shows(t, "⚠ 1 error in settings.json")
  })

  test("a settings file saved in the editor applies", async () => {
    const { t, root } = await setup("tabs.txt", { size: tall, files: { "tabs.txt": "\tx\n" } })
    await until(t, (f) => /1 {6}x/.test(f), "x after a tab of 4")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("workspace settings json")
    await shows(t, "Preferences: Open Workspace Settings (JSON)")
    t.mockInput.pressEnter()
    await shows(t, "settings.json")
    t.mockInput.pressKey("END")
    t.mockInput.pressEnter()
    await t.mockInput.typeText('"editor.tabSize": 2')
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Saved settings.json")
    expect(readFileSync(join(root, ".vstui/settings.json"), "utf8")).toBe('{\n"editor.tabSize": 2\n}\n')
    const tab = locate(await shows(t, "tabs.txt"), "tabs.txt")
    await t.mockMouse.click(tab.x, tab.y)
    await until(t, (f) => /1 {4}x/.test(f), "x after a tab of 2")
  })

  test("Ctrl+, opens settings", async () => {
    const { t } = await setup("a.rs", { kitty: true, size: tall })
    await shows(t, "EXPLORER")
    t.mockInput.pressKey(",", { ctrl: true })
    await shows(t, "Theme Colors")
  })
})

describe("agents", () => {
  const tall = { width: 90, height: 24 }
  const AGENTS_TILE = { x: 2, y: 13 }

  /** User settings that run `body` as a custom agent: an `sh` script that
   * gets the prompt on stdin. */
  function fakeAgent(body: string): string {
    const dir = tempDir("vstui-fake-agent-")
    const script = join(dir, "agent.sh")
    writeFileSync(script, body)
    return JSON.stringify({ "agents.provider": "custom", "agents.customCommand": ["sh", script] })
  }

  async function openAgents(t: TestRendererSetup): Promise<void> {
    await t.mockMouse.click(AGENTS_TILE.x, AGENTS_TILE.y)
    await shows(t, "Enter sends")
  }

  const wide = { width: 138, height: 34 }

  async function menu(t: TestRendererSetup, label: string): Promise<void> {
    t.mockInput.pressTab()
    await shows(t, "Ctrl+U")
    await t.mockInput.typeText(label)
    t.mockInput.pressEnter()
  }

  test("agent workspace restores nested panes, ratios and drafts by project with private text outside layouts", async () => {
    const e = await setup(undefined, { home: true, size: { width: 166, height: 50 } })
    const { t, config, root } = e
    const input = t.mockInput
    const pick = async (label: string) => {
      await shows(t, label)
      await input.typeText(label)
      input.pressEnter()
    }
    await shows(t, "What would you like")
    await input.typeText("private alpha")
    await menu(t, "Split Chat")
    await until(t, f => f.includes("private alpha") && f.includes("What would you like"), "split panes")
    await input.typeText("private beta")
    await menu(t, "Tabs")
    await pick("Add Pane")
    await shows(t, "Terminal")
    input.pressEnter()
    await until(t, f => !f.includes("Add Pane") && f.includes("What would you like"), "third pane")
    await input.typeText("private gamma")
    const all = await shows(t, "private gamma")
    expect(locate(all, "private alpha").x).toBeLessThan(locate(all, "private beta").x)
    expect(locate(all, "private beta").y).toBeLessThan(locate(all, "private gamma").y)
    // A right click on a pane opens its own menu at the pointer.
    const gamma = locate(all, "private gamma")
    await t.mockMouse.click(gamma.x, gamma.y, 2)
    const paneMenu = await shows(t, "Add Pane to the Right…")
    expect(paneMenu).toContain("Move Pane Up")
    expect(paneMenu).not.toContain("Move Pane Down")
    await pick("Split Ratio")
    await shows(t, "30% / 70%")
    input.pressArrow("up")
    input.pressArrow("up")
    input.pressEnter()
    await until(t, f => !f.includes("Split Ratio") && f.includes("private gamma"), "resized panes")
    await menu(t, "Layouts")
    await shows(t, "Save Layout")
    input.pressEnter()
    await shows(t, "Layout Name")
    await input.typeText("Review")
    input.pressEnter()
    await shows(t, "Saved Review")
    const store = new SavedLayouts(join(config, "settings.json"), root)
    const saved = store.list()[0]!.layout
    expect(saved.tree).toMatchObject({ axis: "auto", second: { axis: "auto", ratio: 30 } })
    expect(saved.tabs).toHaveLength(3)
    expect(JSON.stringify(saved)).not.toContain("private")
    await menu(t, "Single View")
    await until(t, f => f.includes("private gamma") && !f.includes("private beta"), "single view")
    await menu(t, "Layouts")
    await shows(t, "Save Layout")
    input.pressEnter()
    await shows(t, "private alpha")
    await input.typeText(" active")
    expect(await shows(t, "private gamma active")).toContain("private beta")
    e.wb.destroy()
    await e.wb.dispose()
    expect(store.current()).toEqual(saved)
    e.wb = new Workbench(t.renderer, e.server.client, root, { onQuit: () => {}, extensions: false })
    await e.wb.start()
    const reopened = await shows(t, "private gamma active")
    expect(reopened).toContain("private alpha")
    expect(reopened).toContain("private beta")
    await input.typeText(" after restart")
    const edited = await shows(t, "after restart")
    expect(locate(edited, "after restart").x).toBeGreaterThan(90)
    expect(locate(edited, "after restart").y).toBeGreaterThan(16)
  })

  test("agent workspace persists messages and drafts across restarts and forgets closed chats", async () => {
    const userSettings = fakeAgent("cat >/dev/null; echo saved-reply")
    const e = await setup(undefined, { home: true, size: wide, userSettings })
    const { t, root } = e
    const restart = async () => {
      e.wb.destroy()
      await e.wb.dispose()
      e.wb = new Workbench(t.renderer, e.server.client, root, { onQuit: () => {}, extensions: false })
      await e.wb.start()
    }
    await shows(t, "What would you like")
    await t.mockInput.typeText("saved-question")
    t.mockInput.pressEnter()
    await shows(t, "saved-reply")
    await t.mockInput.typeText("pending-draft")
    await shows(t, "pending-draft")
    await restart()
    const frame = await shows(t, "pending-draft")
    expect(frame).toContain("saved-question")
    expect(frame).toContain("saved-reply")
    expect(frame).toContain("Reopened project")
    t.mockInput.pressKey("r", { ctrl: true })
    expect(await shows(t, "Chats")).toContain("saved-question")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Chats") && f.includes("pending-draft"), "return from chat list")
    t.mockInput.pressKey("w", { ctrl: true })
    await shows(t, "Close this chat")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "What would you like")
    await restart()
    const blank = await shows(t, "What would you like")
    expect(blank).not.toContain("saved-question")
    expect(blank).not.toContain("pending-draft")
  })

  test("chat explorer opens folders and files, and Ctrl+L restores the draft", async () => {
    const { t } = await setup(undefined, { home: true, size: wide, kitty: true })
    await shows(t, "What would you like")
    const input = t.mockInput
    await input.typeText("check the library")
    input.pressKey("e", { ctrl: true, shift: true })
    const frame = await shows(t, "Files")
    expect(frame).toContain("check the library")
    const folder = locate(frame, "src")
    await t.mockMouse.click(folder.x, folder.y)
    const file = locate(await shows(t, "lib.rs"), "lib.rs")
    await t.mockMouse.click(file.x, file.y)
    const preview = await shows(t, "pub fn f() {}")
    expect(preview).toContain("Read Only")
    expect(preview).not.toContain("OUTLINE")
    input.pressKey("l", { ctrl: true })
    await until(t, f => f.includes("check the library") && !f.includes("Files"), "close file and return to chat")
    input.pressTab()
    await input.typeText("Explorer")
    await shows(t, "Ctrl+Shift+E")
    input.pressEnter()
    const reopened = await shows(t, "Files")
    expect(reopened).toContain("lib.rs")
    const title = locate(reopened, "Files")
    const close = reopened.split("\n")[title.y]!.indexOf("×", title.x)
    expect(close).toBeGreaterThan(title.x)
    await t.mockMouse.click(close, title.y)
    await until(t, f => !f.includes("Files") && f.includes("check the library"), "close tree")
  })

  test("chat Files panel finds names as they are typed and collapses all folders", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    const input = t.mockInput
    await input.typeText("/tree")
    await shows(t, "/tree")
    input.pressEnter()
    const frame = await shows(t, "notes.txt")
    expect(frame).toContain("Files")
    expect(frame).toContain("Enter  Open")
    expect(frame).not.toContain("OUTLINE")
    // Typing "sr" selects the folder src.
    await input.typeText("sr")
    input.pressEnter()
    await shows(t, "lib.rs")
    input.pressArrow("down")
    const open = await shows(t, "lib.rs")
    const title = locate(open, "Files")
    const close = open.split("\n")[title.y]!.indexOf("×", title.x)
    await t.mockMouse.click(close - 3, title.y)
    await until(t, f => !f.includes("lib.rs") && f.includes("notes.txt"), "all folders closed")
    input.pressEscape()
    await until(t, f => !f.includes("notes.txt") && f.includes("What would you like"), "back to the chat")
  })

  test("chat explorer previews artwork and Ctrl+L returns from the preview", async () => {
    const files = { "badge.svg": '<svg width="137" height="71"><rect width="137" height="71" fill="red"/></svg>' }
    const { t } = await setup(undefined, { home: true, size: wide, files })
    await shows(t, "What would you like")
    await t.mockInput.typeText("review badge")
    await menu(t, "Explorer")
    const file = locate(await shows(t, "badge.svg"), "badge.svg")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await t.mockMouse.click(file.x, file.y)
    await shows(t, "137 × 71")
    t.mockInput.pressKey("l", { ctrl: true })
    await until(t, f => f.includes("review badge") && !f.includes("EXPLORER"), "return from the image to the draft")
  })

  test("chat search selects a project match, preserves results and returns to chat", async () => {
    const { t } = await setup(undefined, { home: true, size: wide, kitty: true })
    await shows(t, "What would you like")
    const input = t.mockInput
    await input.typeText("/search")
    await shows(t, "/search")
    input.pressEnter()
    const frame = await shows(t, "SEARCH")
    expect(frame).toContain("What would you like")
    expect(frame).not.toContain("/search")
    await input.typeText("let")
    const results = await shows(t, "1 result in 1 file")
    const match = locate(results, "let x = 1")
    await t.mockMouse.click(match.x, match.y)
    const matchPreview = await shows(t, "Read Only")
    expect(matchPreview).toContain("let x = 1")
    expect(matchPreview).not.toContain("OUTLINE")
    input.pressKey("l", { ctrl: true })
    await shows(t, "What would you like")
    await input.typeText("keep this draft")
    await shows(t, "Projects")
    input.pressKey("f", { ctrl: true, shift: true })
    const again = await shows(t, "1 result in 1 file")
    expect(again).toContain("keep this draft")
    expect(again).not.toContain("Projects")
    input.pressEscape()
    await until(t, f => !f.includes("SEARCH") && f.includes("keep this draft") && f.includes("Projects"), "restore sidebar and draft")
  })

  test("chat explorer and search share a narrow window with the draft without overlap", async () => {
    const { t } = await setup(undefined, { home: true, size: { width: 55, height: 21 }, kitty: true })
    await shows(t, "Claude Code")
    const input = t.mockInput
    await input.typeText("/tree")
    await shows(t, "/tree")
    input.pressEnter()
    const frame = await shows(t, "Files")
    expect(frame).toContain("notes.txt")
    expect(frame).not.toContain("Claude Code")
    input.pressEnter()
    await shows(t, "lib.rs")
    t.resize(wide.width, wide.height)
    expect(await shows(t, "What would you like")).toContain("lib.rs")
    input.pressKey("f", { ctrl: true, shift: true })
    expect(await shows(t, "SEARCH")).not.toContain("Files")
    t.resize(55, 21)
    await until(t, f => f.includes("SEARCH") && !f.includes("Claude Code"), "compact search")
    input.pressKey("l", { ctrl: true })
    expect(await shows(t, "Claude Code")).not.toContain("/tree")
  })

  test("slash commands open from the empty composer and leave literal paths and unknown commands editable", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    const input = t.mockInput
    const cursor = t.renderer.getCursorState()
    await input.typeText("/")
    const frame = await shows(t, "/new")
    expect(frame).not.toContain("Commands")
    expect(frame).not.toContain("/quit")
    expect(locate(frame, "/new").y).toBeLessThan(cursor.y - 1)
    expect(t.renderer.getCursorState()).toMatchObject({ x: cursor.x + 1, y: cursor.y, visible: true })
    input.pressEscape()
    await until(t, f => !f.includes("/new") && f.includes("What would you like"), "dismiss command list")
    await input.typeText("/attach")
    await shows(t, "/attach")
    input.pressEnter()
    const menu = await shows(t, "Choose Image")
    expect(menu).toContain("Choose File")
    input.pressEscape()
    await until(t, f => !f.includes("Choose Image"), "exit attachments")
    await input.typeText("/explain this")
    input.pressEnter()
    await until(t, f => f.includes("/explain this") && !f.includes("/new") && f.includes("Claude Code"), "literal agent command")
    await input.typeText(" src/main.ts")
    await shows(t, "/explain this src/main.ts")
  })

  test("slash completion follows the composer cursor, keeps edits on Escape and never executes paths", async () => {
    const e = await setup(undefined, { home: true, size: wide, userSettings: fakeAgent("cat >/dev/null; echo unexpected-send") })
    const { t } = e
    const input = t.mockInput
    await shows(t, "sh  ▾")
    const start = t.renderer.getCursorState()
    await input.typeText("/ren")
    const renaming = await shows(t, "/rename")
    expect(renaming.split("\n")[start.y - 1]).toContain("/ren")
    expect(t.renderer.getCursorState()).toMatchObject({ x: start.x + 4, y: start.y, visible: true })
    input.pressEscape()
    await until(t, f => !f.includes("/rename") && f.includes("/ren"), "command prefix preserved")
    await input.typeText("/file.md")
    expect(await shows(t, "/ren/file.md")).not.toContain("/rename")
    for (const _ of "/ren/file.md") input.pressBackspace()
    await until(t, f => !f.includes("/ren") && t.renderer.getCursorState().x === start.x, "clear draft")
    await input.typeText("/quit/config")
    const path = await shows(t, "/quit/config")
    expect(path.split("/quit")).toHaveLength(2)
    input.pressEnter()
    await input.typeText(" kept")
    await shows(t, "/quit/config kept")
    expect(e.quits).toBe(0)
  })

  test("slash keyboard navigation executes the selected item and a pasted command stays literal", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    const input = t.mockInput
    await shows(t, "Claude Code  ▾")
    await input.typeText("/")
    await shows(t, "/new")
    input.pressArrow("down")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, f => f.includes("Rename Chat") && !f.includes("/rename"), "selected rename action")
    input.pressEscape()
    await until(t, f => !f.includes("Rename Chat"), "dismiss rename")
    await input.typeText("/")
    await shows(t, "/new")
    await input.pasteBracketedText("/tmp/a.md")
    const path = await until(t, f => f.includes("/tmp/a.md") && !f.includes("/new"), "literal paste")
    expect(path).not.toContain("//tmp")
    await input.typeText(" /quit")
    const ordinary = await shows(t, "/tmp/a.md /quit")
    expect(ordinary.split("/quit")).toHaveLength(2)
  })

  /** Waits for a model that the CLI listed: `model` is on the screen as the
   * search and as a row of the menu. */
  const listed = (t: TestRendererSetup, model: string) => until(t, f => f.split(model).length > 2, "the listed model " + model)

  test("switching models across providers while running keeps the queued model and starts a fresh CLI session", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const cli = join(tempDir("vstui-running-switch-"), "codex")
    writeFileSync(cli, listing("codex", [{ slug: "gpt-next", visibility: "list" }]), { mode: 0o755 })
    const userSettings = agentPaths({ codex: cli })
    const { t, config, root, server } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const accounts = new ProviderAccounts(join(config, "settings.json"))
    const account = accounts.add("codex", "Studio")
    accounts.select("codex", account.id)
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    const calls: AgentsSendParams[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method !== "agents/send") return call(method as never, params)
      return { turn: calls.push(structuredClone(params)), context: null }
    }) as typeof server.client.call
    const emit = (turn: number, event: object) => {
      server.client.receive(JSON.stringify({ method: "agents/event", params: { turn, event } }) + "\n")
    }
    const done = { type: "done", ok: true, stopped: false }
    await shows(t, "What would you like")
    await input.typeText("private question")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 1, "Claude running")
    await input.typeText("next request")
    const point = locate(await shows(t, "Claude Code  ▾"), "Claude Code  ▾")
    await t.mockMouse.click(point.x, point.y)
    await shows(t, "Model ID")
    await input.typeText("gpt-next")
    await listed(t, "gpt-next")
    input.pressEnter()
    await shows(t, "gpt-next  ▾")
    expect(chat.running?.turn).toBe(1)
    expect(chat.input.text).toBe("next request")
    input.pressEnter()
    await shows(t, "Queue 1")
    expect(calls).toHaveLength(1)
    emit(1, { type: "usage", used: 300 })
    emit(1, { type: "text", text: "Private reply?\n1. Yes\n2. No" })
    emit(1, done)
    await until(t, () => chat.running?.turn === 2, "Codex running")
    expect(calls[1]).toMatchObject({ provider: "codex", accountId: account.id, options: { model: "gpt-next" } })
    expect(calls[1]?.prompt).toEndWith("next request")
    expect(calls[1]?.prompt).toContain("Private reply?")
    expect(calls[1]?.chatId).not.toBe(calls[0]?.chatId)
    expect(calls[1]?.resume).toBeUndefined()
    expect(chat.entries[1]).toMatchObject({ kind: "agent", text: "Private reply?\n1. Yes\n2. No" })
    expect(chat.contextUsage).toBeUndefined()
    emit(2, done)
    await until(t, () => !chat.running, "Codex finished")
  })

  test("changing models keeps one chat and resumes only within the selected provider and account", async () => {
    const bin = tempDir("vstui-model-switch-")
    const fake = (name: "claude" | "codex", start: string, events: unknown[]) => {
      const file = join(bin, name)
      writeFileSync(file, [
        start, "printf '%s\\n' \"$@\" > last-options", "cat > last-prompt", ...events.map(event => "echo '" + JSON.stringify(event) + "'"),
      ].join("\n"), { mode: 0o755 })
      return file
    }
    const models = ["gpt-first", "gpt-second"].map(slug => ({ slug, visibility: "list", context_window: 272000 }))
    const noteAccount = '#!/bin/sh\n[ "$*" != "debug models" ] || printf %s "${CODEX_HOME##*/}" > "$0.account"\n'
    const userSettings = agentPaths({
      claude: fake("claude", listing("claude", []), [
        { type: "system", subtype: "init", session_id: "claude-first" },
        { type: "assistant", message: { id: "a", content: [{ type: "text", text: "private response" }] } },
      ]),
      codex: fake("codex", noteAccount + listing("codex", models), [
        { type: "thread.started", thread_id: "codex-first" },
        { type: "item.completed", item: { type: "agent_message", text: "codex response" } },
        { type: "turn.completed", usage: { input_tokens: 4000, output_tokens: 27 } },
      ]),
    })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, config, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const accounts = new ProviderAccounts(join(config, "settings.json"))
    const account = accounts.add("codex", "Studio")
    accounts.select("codex", account.id)
    await shows(t, "Claude Code  ▾")
    const sessions = projectChats.get(root)!
    const chat = sessions.active
    const input = t.mockInput
    const send = async () => {
      const before = chat.entries.length
      input.pressEnter()
      await until(t, () => chat.entries.length === before + 2 && !chat.running, "a complete CLI turn")
      return readFileSync(join(root, "last-prompt"), "utf8").trimEnd()
    }
    const change = async (from: string, to: string) => {
      const point = locate(await shows(t, from + "  ▾"), from + "  ▾")
      await t.mockMouse.click(point.x, point.y)
      await shows(t, "Model ID")
      await input.typeText(to)
      await listed(t, to)
      input.pressEnter()
      await shows(t, to + "  ▾")
      expect(sessions.active).toBe(chat)
      expect(sessions.chats).toHaveLength(1)
    }
    await input.typeText("private question")
    await send()
    const original = chat.sessionId
    await input.typeText("visible draft")
    await change("Claude Code", "gpt-first")
    expect(chat.sessionId).not.toBe(original)
    expect(chat.accountId).toBe(account.id)
    // The account that runs the turns lists the models.
    expect(readFileSync(join(bin, "codex.account"), "utf8")).toBe(account.id)
    expect(chat.input.text).toBe("visible draft")
    expect(chat.entries[1]).toMatchObject({ text: "private response" })
    await shows(t, "Claude → gpt-first")
    const shared = await send()
    expect(shared).toContain('[{"role":"user","text":"private question"},{"role":"assistant","text":"private response"}]')
    expect(shared.endsWith("\n\nvisible draft")).toBe(true)
    await menu(t, "Context")
    const limit = await shows(t, "272,000 tokens")
    expect(limit).toContain("Model limit")
    expect(limit).not.toMatch(/4,027|Include Active File|Restored Messages/)
    input.pressEscape()
    await until(t, frame => !frame.includes("Model limit"), "context card dismissed")
    const codex = chat.sessionId
    await input.typeText("second request")
    await shows(t, "second request")
    await change("gpt-first", "gpt-second")
    await shows(t, "gpt-first → gpt-second")
    expect(chat.sessionId).toBe(codex)
    expect(chat.accountId).toBe(account.id)
    expect(await send()).toBe("second request")
    const args = readFileSync(join(root, "last-options"), "utf8")
    expect(args).toContain("resume\n")
    expect(args).toContain("codex-first")
    expect(args).toContain("--model\ngpt-second")
    await input.typeText("back again")
    input.pressKey("u", { ctrl: true })
    await shows(t, "Provider Accounts")
    input.pressArrow("up")
    input.pressEnter()
    await shows(t, "Claude Code  ▾")
    expect(sessions.active).toBe(chat)
    expect(chat.sessionId).not.toBe(codex)
    expect(chat.sessionId).not.toBe(original)
    await shows(t, "gpt-second → Claude")
    expect(chat.entries).toHaveLength(9)
    const back = await send()
    expect(back).toContain('{"role":"user","text":"second request"}')
    expect(back.endsWith("\n\nback again")).toBe(true)
    expect(readFileSync(join(root, "last-options"), "utf8")).not.toContain("--resume")
  })

  test("Claude reports its actual model without pinning a default or the alias of a listed model", async () => {
    const cli = join(tempDir("vstui-claude-model-"), "claude")
    writeFileSync(cli, [
      listing("claude", [{ value: "default", resolvedModel: "claude-opus-5-6" }, { value: "sonnet", resolvedModel: "claude-sonnet-5-6" }]),
      'printf "%s\\n" "$@" > cli-options', "cat >/dev/null",
      "echo '" + JSON.stringify({ type: "system", subtype: "init", session_id: "session", model: "claude-opus-5-6", claude_code_version: "2.1.354" }) + "'",
      "echo '" + JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", content: [{ type: "text", text: "response" }] } }) + "'",
    ].join("\n"), { mode: 0o755 })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const userSettings = agentPaths({ claude: cli })
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const input = t.mockInput
    await shows(t, "Claude Code  ▾")
    const chat = projectChats.get(root)!.active
    const send = async () => {
      const before = chat.entries.length
      await input.typeText("test")
      input.pressEnter()
      await until(t, f => !chat.running && chat.entries.length === before + 2 && f.includes("Opus 5.5  ▾"), "resolved model")
      return readFileSync(join(root, "cli-options"), "utf8")
    }
    await input.typeText("/model")
    input.pressEnter()
    expect(await shows(t, "CLI 2.1.354")).toContain("Default · Opus 5.6")
    input.pressEscape()
    await until(t, f => !f.includes("Model ID"), "closed model picker")
    expect(await send()).not.toContain("--model")
    expect(chat.options.model).toBeUndefined()
    expect(chat.claudeVersion).toBe("2.1.354")
    await input.typeText("/model")
    input.pressEnter()
    await shows(t, "Claude Sonnet 5.6")
    await input.typeText("sonnet 5.6")
    input.pressEnter()
    // The list named the version before a turn used the model.
    await shows(t, "Opus 5.5 → Sonnet 5.6")
    await shows(t, "Sonnet 5.6  ▾")
    expect(await send()).toContain("--model\nsonnet\n")
    expect(chat.options.model).toBe("sonnet")
  })

  test("SSH lists the models of the host's CLI through its server and never checks for an update", async () => {
    const cli = join(tempDir("vstui-claude-ssh-"), "claude")
    writeFileSync(cli, [
      listing("claude", [{ value: "sonnet", resolvedModel: "claude-sonnet-5-5" }]), "cat >/dev/null",
      "echo '" + JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5-5", claude_code_version: "2.1.354" }) + "'",
      "echo '" + JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "remote reply" }] } }) + "'",
    ].join("\n"), { mode: 0o755 })
    const userSettings = agentPaths({ claude: cli })
    let checks = 0
    const providerUpdates = new ProviderUpdates(async () => { checks++; return "3.0.0" })
    const { t, server } = await setup(undefined, { home: true, size: wide, userSettings, providerUpdates, remote: { host: "box", path: "" } })
    const asked: unknown[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = ((method: string, params: never) => {
      if (method === "agents/models") asked.push(params)
      return call(method as never, params)
    }) as typeof server.client.call
    await shows(t, "Claude Code  ▾")
    await t.mockInput.typeText("hello")
    t.mockInput.pressEnter()
    await shows(t, "remote reply")
    await shows(t, "Opus 5.5  ▾")
    await t.mockInput.typeText("/model")
    t.mockInput.pressEnter()
    expect(await shows(t, "CLI 2.1.354")).toContain("Claude Sonnet 5.5")
    expect(asked).toEqual([{ provider: "claude" }])
    expect(checks).toBe(0)
  })

  test("a folder that is not trusted lists the models too, but no update of the CLI", async () => {
    const cli = join(tempDir("vstui-untrusted-models-"), "claude")
    writeFileSync(cli, listing("claude", [{ value: "sonnet", resolvedModel: "claude-sonnet-5-5" }]), { mode: 0o755 })
    let checks = 0
    const providerUpdates = new ProviderUpdates(async () => { checks++; return "3.0.0" })
    const { t } = await setup(undefined, { home: true, size: wide, trusted: false, userSettings: agentPaths({ claude: cli }), providerUpdates })
    await shows(t, "Claude Code  ▾")
    await t.mockInput.typeText("/model")
    t.mockInput.pressEnter()
    expect(await shows(t, "CLI 2.1.354")).toContain("Claude Sonnet 5.5")
    expect(checks).toBe(0)
  })

  test("composer changes effort during a running turn for the next queued message", async () => {
    const cli = join(tempDir("vstui-running-effort-"), "claude")
    const list = listing("claude", [{ value: "default" }, { value: "opus", supportsEffort: true, supportedEffortLevels: ["low", "high"] }])
    writeFileSync(cli, list + "\ncat >/dev/null\nwhile [ ! -f release ]; do sleep 0.03; done\n", { mode: 0o755 })
    const userSettings = agentPaths({ claude: cli })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("first")
    input.pressEnter()
    await shows(t, "Working…")
    const at = locate(await shows(t, "Claude Code  ▾"), "Claude Code  ▾")
    await t.mockMouse.click(at.x, at.y)
    await shows(t, "Claude Opus")
    input.pressArrow("down")
    input.pressArrow("right")
    input.pressEnter()
    await until(t, () => !!chat.options.effort, "effort selected while running")
    await input.typeText("next")
    input.pressEnter()
    await shows(t, "Queue 1")
    expect(chat.options.model).toBeTruthy()
    expect(chat.queue.next?.options.model).toBe(chat.options.model)
    expect(chat.queue.next?.options.effort).toBe(chat.options.effort)
    expect(chat.running?.turn).toBe(1)
    writeFileSync(join(root, "release"), "")
    await until(t, () => !chat.running && !chat.queue.count, "queued turn finished")
  })

  test("composer model and permission controls change only the accepted turn and preserve a cancelled draft", async () => {
    const cli = join(tempDir("vstui-options-"), "claude")
    const answer = JSON.stringify({ type: "assistant", message: { id: "msg-1", content: [{ type: "text", text: "options-applied" }] } })
    const pinned = { value: "claude-opus-5-5", supportsEffort: true, supportedEffortLevels: ["low", "high"], supportsFastMode: true }
    writeFileSync(cli, listing("claude", [{ value: "default" }, pinned]) +
      "\nprintf '%s\\n' \"$@\" > cli-options\ncat > cli-prompt\necho '" + answer + "'\n", { mode: 0o755 })
    const userSettings = agentPaths({ claude: cli })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const input = t.mockInput
    const click = async (label: string) => {
      const at = locate(await shows(t, label), label)
      await t.mockMouse.click(at.x, at.y)
    }
    await click("Claude Code  ▾")
    await shows(t, "Claude Opus 5.5")
    input.pressArrow("down")
    input.pressArrow("right")
    input.pressKey(" ")
    input.pressEnter()
    await shows(t, "Opus 5.5 Low")
    await input.typeText("/approval")
    input.pressEnter()
    await click("Ask for Approval")
    await until(t, f => !f.includes("Ask for Approval"), "approval menu closed")
    const chat = projectChats.get(root)!.active
    chat.input.set("> quoted line\n> second line\n\n")
    await input.typeText("my unsent text")
    input.pressEnter()
    await shows(t, "Approve this turn")
    input.pressEscape()
    await until(t, f => f.includes("my unsent text") && !f.includes("Approve this turn"), "cancelled turn")
    expect(chat.input.text).toBe("> quoted line\n> second line\n\nmy unsent text")
    expect(existsSync(join(root, "cli-options"))).toBe(false)
    input.pressEnter()
    await shows(t, "Approve this turn")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "options-applied")
    expect(chat.input.empty).toBe(true)
    expect(readFileSync(join(root, "cli-prompt"), "utf8")).toContain("> quoted line\n> second line\n\nmy unsent text")
    const args = readFileSync(join(root, "cli-options"), "utf8")
    expect(args).toContain("--model\nclaude-opus-5-5")
    expect(args).toContain("--effort\nlow")
    expect(args).toContain('"fastMode":true')
    expect(args).toContain("--permission-mode\nmanual")
    await input.typeText("again")
    input.pressEnter()
    await shows(t, "Approve this turn")
  })

  test("message history opens beside the clicked split, filters user questions, and jumps without changing either draft", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const input = t.mockInput
    const sessions = projectChats.get(root)!
    const left = sessions.active
    left.input.set("draft on left")
    for (let i = 1; i <= 18; i++) {
      left.begin(i, "left question " + i + (i === 2 ? "\n" + "test ".repeat(65) + "needle" : ""), null, Date.now())
      left.apply(i, { type: "text", text: "reply " + i + "\n".repeat(2) + "details" })
      left.apply(i, { type: "done", ok: true, stopped: false })
    }
    await menu(t, "Split Chat")
    await until(t, f => f.includes("draft on left") && f.includes("What would you like"), "split chats")
    const right = sessions.active
    right.begin(19, "right question", null, 0)
    right.apply(19, { type: "done", ok: true, stopped: false })
    await input.typeText("draft on right")
    const frame = await shows(t, "draft on right")
    const ticks = frame.split("\n").flatMap((row, y) => {
      const x = row.indexOf("━━")
      return x > wide.width / 3 && x < wide.width * 2 / 3 ? [{ x, y }] : []
    })
    expect(ticks).toHaveLength(1)
    await t.mockMouse.click(ticks[0]!.x, ticks[0]!.y)
    const menuFrame = await shows(t, "Filter messages")
    expect(sessions.active).toBe(left)
    expect(locate(menuFrame, "Filter messages").x).toBeLessThan(wide.width / 2)
    expect(menuFrame).toContain("18  left question 18")
    await input.typeText("NEEDLE")
    await shows(t, "2  left question 2")
    input.pressEnter()
    await until(t, f => !f.includes("Filter messages") && f.includes("left question 2") && left.currentQuestion === 1, "filtered question")
    expect(left.input.text).toBe("draft on left")
    expect(right.input.text).toBe("draft on right")
    expect(right.firstVisibleRow).toBe(0)
    left.input.set("")
    await input.typeText("/history")
    input.pressEnter()
    await shows(t, "Filter messages")
    await input.typeText("left question 8")
    input.pressEnter()
    await until(t, f => f.includes("left question 8") && left.currentQuestion === 7, "keyboard question jump")
    expect(left.entries.filter(e => e.kind === "user")).toHaveLength(18)
  })

  test("full access prompts once on selection and covers queued retries until the mode changes", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, server } = await setup(undefined, { home: true, size: wide, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    const calls: AgentsSendParams[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method !== "agents/send") return call(method as never, params)
      const turn = calls.push(structuredClone(params))
      if (turn === 2) throw new Error("agent refused this request")
      return { turn, context: null }
    }) as typeof server.client.call
    const finish = (turn: number) => {
      for (const event of [{ type: "text", text: "result" }, { type: "done", stopped: false, ok: true }]) {
        server.client.receive(JSON.stringify({ method: "agents/event", params: { turn, event } }) + "\n")
      }
    }
    await shows(t, "What would you like")
    const select = async (label: string) => {
      await input.typeText("/approval")
      input.pressEnter()
      await shows(t, "Ask for Approval")
      const at = locate(await shows(t, label), label)
      await t.mockMouse.click(at.x, at.y)
    }
    await select("Full Access")
    await shows(t, "Allow full access for this chat?")
    input.pressEnter()
    await until(t, f => !f.includes("Allow full access"), "cancel by default")
    expect(chat.options.approval).toBeUndefined()
    await select("Full Access")
    await shows(t, "Allow full access for this chat?")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => chat.fullAccessApproved, "full access enabled")
    expect(chat.options).toEqual({ approval: "full" })
    await input.typeText("first")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 1, "first confirmed request")
    await input.typeText("second")
    input.pressEnter()
    await shows(t, "Queue 1")
    finish(1)
    const point = locate(await shows(t, "Queue paused 1"), "Queue paused 1")
    await t.mockMouse.click(point.x, point.y)
    await shows(t, "Resume Queue")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 3, "retry without another prompt")
    expect(calls.map(c => c.prompt)).toEqual(["first", "second", "second"])
    for (const call of calls) expect(call.options).toEqual({ approval: "full", confirmed: true })
    finish(3)
    await until(t, () => !chat.running, "retry completed")
    await select("Ask for Approval")
    await until(t, () => !chat.fullAccessApproved, "full access revoked")
    await select("Full Access")
    await shows(t, "Allow full access for this chat?")
    input.pressEscape()
    expect(chat.options.approval).toBe("ask")
  })

  test("answer choices hold the queue and send only a clicked label before queued work, preserving the draft", async () => {
    const userSettings = fakeAgent([
      'prompt=$(cat); echo "$prompt" >> sent',
      'if [ "$prompt" = "start" ]; then',
      '  while [ ! -f release ]; do sleep 0.03; done',
      "  printf 'Which color?\\n1. Blue\\n2. Green\\n'",
      "else echo complete; fi",
    ].join("\n"))
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("start")
    input.pressEnter()
    await until(t, () => !!chat.running, "start")
    await input.typeText("later")
    input.pressEnter()
    await shows(t, "Queue 1")
    await input.typeText("unsent draft")
    writeFileSync(join(root, "private.txt"), "kept local")
    expect(await chat.files.paste(join(root, "private.txt"), root)).toBe(true)
    writeFileSync(join(root, "release"), "")
    const frame = await shows(t, "Choose an answer")
    expect(chat.queue.count).toBe(1)
    expect(chat.question?.options).toEqual(["1. Blue", "2. Green"])
    expect(readFileSync(join(root, "sent"), "utf8")).toBe("start\n")
    const y = locate(frame, "Choose an answer").y
    const x = frame.split("\n")[y]!.indexOf("2. Green")
    expect(x).toBeGreaterThan(0)
    await t.mockMouse.pressDown(x, y)
    await t.mockMouse.release(frame.split("\n")[y]!.indexOf("1. Blue"), y)
    await t.renderOnce()
    expect(chat.question?.options).toHaveLength(2)
    expect(readFileSync(join(root, "sent"), "utf8")).toBe("start\n")
    await t.mockMouse.click(x, y)
    await until(t, () => !chat.running && !chat.queue.count, "queued work after the reply")
    expect(readFileSync(join(root, "sent"), "utf8")).toBe("start\n2. Green\nlater\n")
    expect(chat.input.text).toBe("unsent draft")
    expect(chat.files.names).toEqual(["private.txt"])
    expect(chat.question).toBeUndefined()
  })

  test("answer choices use keyboard selection, preserve plan and approval, and ignore unfinished or failed turns", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, server } = await setup(undefined, { home: true, size: wide, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    const calls: AgentsSendParams[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method !== "agents/send") return call(method as never, params)
      return { turn: calls.push(structuredClone(params)), context: null }
    }) as typeof server.client.call
    const emit = (turn: number, event: object) => {
      server.client.receive(JSON.stringify({ method: "agents/event", params: { turn, event } }) + "\n")
    }
    const done = { type: "done", ok: true, stopped: false }
    const tool = { type: "tool", name: "AskUserQuestion", detail: JSON.stringify({ question: "Which size?", options: ["Small", "Large"] }) }
    await shows(t, "What would you like")
    chat.planning = true
    await input.typeText("plan chat")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 1, "planning")
    emit(1, tool)
    await until(t, () => chat.entries.at(-1)?.kind === "tool", "CLI question tool")
    expect(chat.question).toBeUndefined()
    emit(1, done)
    await shows(t, "Choose an answer")
    input.pressEnter()
    await shows(t, "Dismiss question")
    input.pressEscape()
    await until(t, f => !f.includes("Dismiss question"), "close without sending")
    expect(calls).toHaveLength(1)
    chat.options = { approval: "ask", model: "chosen" }
    input.pressEnter()
    await shows(t, "Dismiss question")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Approve this turn?")
    input.pressEnter()
    await until(t, f => !f.includes("Approve this turn?"), "denied choice")
    expect(calls).toHaveLength(1)
    expect(chat.question?.question).toBe("Which size?")
    input.pressEnter()
    await shows(t, "Dismiss question")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Approve this turn?")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 2, "selected answer")
    expect(calls[1]).toMatchObject({ prompt: "2. Large", bufferId: null, chatId: chat.sessionId, options: { approval: "plan", model: "chosen" } })
    emit(2, tool)
    emit(2, { ...done, ok: false })
    await until(t, () => !chat.running, "failed turn")
    expect(chat.question).toBeUndefined()
    expect(calls).toHaveLength(2)
  })

  test("a completed PR task displays a clickable status without adding it to the next prompt", async () => {
    const url = "https://github.com/sample/repo/pull/42"
    const userSettings = fakeAgent("cat >> sent; echo 'Created [PR](" + url + ")'")
    const requests: string[] = []
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats,
      readPullRequest: async (dir, link) => {
        requests.push(dir + ":" + link)
        return { url, label: "PR #42 · OPEN · CI ✓ · APPROVED" }
      },
    })
    await shows(t, "What would you like")
    await t.mockInput.typeText("create a PR")
    t.mockInput.pressEnter()
    await shows(t, "PR #42 · OPEN · CI ✓ · APPROVED")
    expect(requests).toEqual([root + ":" + url])
    const chat = projectChats.get(root)!.active
    expect(chat.entries).toHaveLength(2)
    expect(chat.transcript().at(-1)?.files?.[0]?.file.path).toBe(url)
    await t.mockInput.typeText("follow up")
    t.mockInput.pressEnter()
    await until(t, () => requests.length === 2, "refresh after follow-up")
    expect(readFileSync(join(root, "sent"), "utf8")).not.toContain("APPROVED")
  })

  test("answer choices support explicit dismissal without sending a queued message", async () => {
    const userSettings = fakeAgent("cat >> sent; while [ ! -f release ]; do sleep 0.03; done; printf 'Proceed?\\n1. Yes\\n2. No\\n'")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("start")
    input.pressEnter()
    await input.typeText("held")
    input.pressEnter()
    await shows(t, "Queue 1")
    writeFileSync(join(root, "release"), "")
    await shows(t, "Choose an answer")
    input.pressEnter()
    await shows(t, "Dismiss question")
    input.pressArrow("down")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue paused 1")
    expect(chat.question).toBeUndefined()
    expect(readFileSync(join(root, "sent"), "utf8").trim()).toBe("start")
  })

  test("send now stops the current turn and sends the selected message before the rest", async () => {
    const userSettings = fakeAgent('prompt=$(cat); echo "$prompt" >> sent; if [ "$prompt" = first ]; then while true; do sleep 0.03; done; fi; echo answer')
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await shows(t, "What would you like")
    for (const prompt of ["first", "second", "urgent"]) {
      await input.typeText(prompt)
      input.pressEnter()
    }
    await until(t, () => existsSync(join(root, "sent")) && chat.queue.count === 2, "two queued turns")
    await input.typeText("draft")
    const at = locate(await shows(t, "Queue 2"), "Queue 2")
    await t.mockMouse.click(at.x, at.y)
    await shows(t, "Message Queue")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Stop and Send Now")
    input.pressArrow("down")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => !chat.running && !chat.queue.count, "priority turn and remaining queue")
    expect(readFileSync(join(root, "sent"), "utf8").trim().split("\n")).toEqual(["first", "urgent", "second"])
    expect(chat.input.text).toBe("draft")
  })

  test("message queue holds a menu selection, edits in place, removes one turn and preserves a separate draft", async () => {
    const userSettings = fakeAgent("cat >> sent; echo >> sent; while [ ! -f release ]; do sleep 0.03; done; echo answer")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    await shows(t, "What would you like")
    const input = t.mockInput
    const chat = projectChats.get(root)!.active
    for (const prompt of ["first", "second", "remove-me", "fourth"]) {
      await input.typeText(prompt)
      if (prompt === "second") {
        const add = locate(await shows(t, "+ Queue"), "+ Queue")
        await t.mockMouse.click(add.x, add.y)
      } else input.pressEnter()
    }
    await shows(t, "Queue 3")
    expect(chat.entries).toHaveLength(1)
    await input.typeText("separate draft")
    const point = locate(await shows(t, "Queue 3"), "Queue 3")
    await t.mockMouse.click(point.x + 1, point.y)
    await shows(t, "Message Queue")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Remove")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue 2")
    await t.mockMouse.click(point.x + 1, point.y)
    await shows(t, "Message Queue")
    writeFileSync(join(root, "release"), "")
    await until(t, () => !chat.running, "the first turn to finish while reviewing the queue")
    expect(chat.queue.count).toBe(2)
    input.pressEnter()
    await shows(t, "Remove")
    input.pressEnter()
    await shows(t, "Edit 1/2")
    expect(chat.input.text).toBe("second")
    await input.pasteBracketedText("\nupdated")
    input.pressEnter()
    await until(t, () => !chat.running && !chat.queue.count, "the queue to drain")
    expect(chat.entries.filter(e => e.kind === "user").map(e => e.text)).toEqual(["first", "second\nupdated", "fourth"])
    expect(chat.input.text).toBe("separate draft")
    expect(readFileSync(join(root, "sent"), "utf8").trim().replace(/\n+/g, "\n")).toBe("first\nsecond\nupdated\nfourth")
  })

  test("two split agents and another top tab run independent processes and stop only the focused turn", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const userSettings = fakeAgent([
      'prompt=$(cat)',
      'echo $$ > "started-$prompt"',
      'while [ ! -f "release-$prompt" ]; do sleep 0.03; done',
      'echo "reply-$prompt"',
    ].join("\n"))
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const sessions = projectChats.get(root)!
    const input = t.mockInput
    const send = async (prompt: string) => {
      await input.typeText(prompt)
      input.pressEnter()
      await until(t, () => existsSync(join(root, "started-" + prompt)), "started " + prompt)
      return sessions.active
    }
    await shows(t, "What would you like")
    const first = await send("alpha")
    await menu(t, "Split Chat")
    await until(t, () => sessions.active !== first, "second pane")
    const second = await send("beta")
    expect(first.tab).toBe(second.tab)
    expect(sessions.tabs).toHaveLength(1)
    await input.typeText("later")
    input.pressEnter()
    await shows(t, "Queue 1")
    input.pressKey("n", { ctrl: true })
    await until(t, () => sessions.tabs.length === 2, "new tab")
    expect(sessions.active.entries).toHaveLength(0)
    expect(sessions.active.hasDraft).toBe(false)
    const third = await send("gamma")
    expect(third.tab).not.toBe(first.tab)
    expect(new Set([first, second, third].map(chat => chat.sessionId)).size).toBe(3)
    const pids = ["alpha", "beta", "gamma"].map(name => readFileSync(join(root, "started-" + name), "utf8").trim())
    expect(new Set(pids).size).toBe(3)
    input.pressEscape()
    await until(t, () => !third.running, "only gamma stopped")
    expect(first.running).toBeDefined()
    expect(second.running).toBeDefined()
    input.pressKey("\x1b[6;5~")
    await until(t, f => f.includes("alpha") && f.includes("beta") && sessions.active === second, "first tab restored")
    for (const name of ["alpha", "beta", "later"]) writeFileSync(join(root, "release-" + name), "")
    await until(t, f => f.includes("reply-alpha") && f.includes("reply-later") && !sessions.running, "both panes finished")
    expect(JSON.stringify(first.entries)).not.toContain("reply-beta")
    expect(JSON.stringify(second.entries)).toContain("reply-beta")
    expect(JSON.stringify(third.entries)).not.toContain("reply-")
  })

  test("legacy message queue dispatches to the original chat after a tab switch and pauses if an attachment changes", async () => {
    const userSettings = fakeAgent("cat >> sent; while [ ! -f release ]; do sleep 0.03; done; echo answer")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats, maxConcurrentChats: 1 })
    await shows(t, "What would you like")
    const input = t.mockInput
    const sessions = projectChats.get(root)!
    const first = sessions.active
    await input.typeText("one")
    input.pressEnter()
    await input.typeText("two")
    input.pressEnter()
    await shows(t, "Queue 1")
    await input.typeText("/new")
    input.pressEnter()
    await until(t, () => sessions.active !== first, "second chat")
    const second = sessions.active
    await input.pasteBracketedText(join(root, "notes.txt"))
    await shows(t, "notes.txt")
    await input.typeText("three")
    input.pressEnter()
    await shows(t, "Send file contents")
    expect(second.queue.count).toBe(0)
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue 1")
    expect(second.files.count).toBe(0)
    writeFileSync(join(root, "notes.txt"), "must not be sent")
    await input.typeText("four")
    input.pressEnter()
    await shows(t, "Queue 2")
    writeFileSync(join(root, "release"), "")
    await shows(t, "Queue paused")
    expect(first.entries.filter(e => e.kind === "user").map(e => e.text)).toEqual(["one", "two"])
    expect(second.entries).toHaveLength(0)
    expect(second.queue.count).toBe(2)
    expect(second.queue.items[0]!.files.names).toEqual(["notes.txt"])
    expect(readFileSync(join(root, "sent"), "utf8").replace(/\s/g, "")).toBe("onetwo")
    await input.typeText("/queue")
    input.pressEnter()
    await shows(t, "Resume Queue")
    input.pressEnter()
    await shows(t, "Remove")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue paused 1")
    await input.typeText("/queue")
    input.pressEnter()
    await shows(t, "Resume Queue")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => second.entries.length === 2 && !second.running, "remaining turn after explicit resume")
    expect(second.entries[0]).toMatchObject({ kind: "user", text: "four" })
    expect(second.queue.count).toBe(0)
  })

  test("message queue waits for the coordinator, binds each approval to one prompt and retains rejected requests", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, server } = await setup(undefined, { home: true, size: wide, projectChats })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    const calls: AgentsSendParams[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method !== "agents/send") return call(method as never, params)
      const turn = calls.push(structuredClone(params))
      if (turn === 5) throw new Error("agent refused this request")
      return { turn, context: null }
    }) as typeof server.client.call
    const finish = (turn: number) => {
      for (const event of [{ type: "text", text: "result" }, { type: "done", stopped: false, ok: true }]) {
        server.client.receive(JSON.stringify({ method: "agents/event", params: { turn, event } }) + "\n")
      }
    }
    await shows(t, "What would you like")
    await input.typeText("initial")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 1, "first request")
    chat.options = { model: "worker-model", approval: "ask" }
    await input.typeText("/orchestrate inspect | verify")
    input.pressEnter()
    await shows(t, "Approve this turn?")
    expect(chat.queue.count).toBe(0)
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue 1")
    chat.options = { model: "final-model", approval: "full" }
    await input.typeText("last")
    input.pressEnter()
    await shows(t, "Allow unrestricted actions")
    input.pressEnter()
    await until(t, f => !f.includes("Allow unrestricted actions"), "denied approval")
    expect(chat.queue.count).toBe(1)
    expect(chat.input.text).toBe("last")
    input.pressEnter()
    await shows(t, "Allow unrestricted actions")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Queue 2")
    chat.options = {}
    await input.typeText("independent draft")
    finish(1)
    await until(t, () => calls.length === 3, "both workers")
    expect(calls[1]?.options).toMatchObject({ model: "worker-model", worker: true })
    expect(calls[2]?.options?.confirmed).toBeUndefined()
    finish(3)
    finish(2)
    await until(t, () => chat.running?.turn === 4, "coordinator")
    expect(calls).toHaveLength(4)
    expect(calls[3]?.options).toEqual({ model: "worker-model", approval: "ask", confirmed: true })
    finish(4)
    await shows(t, "Queue paused 1")
    expect(calls[4]).toMatchObject({ prompt: "last", options: { model: "final-model", approval: "full", confirmed: true } })
    expect(chat.queue.items[0]?.options.confirmed).toBeUndefined()
    expect(chat.input.text).toBe("independent draft")
    const at = locate(t.captureCharFrame(), "Queue paused 1")
    await t.mockMouse.click(at.x, at.y)
    await shows(t, "Resume Queue")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Allow unrestricted actions")
    expect(calls).toHaveLength(5)
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => chat.running?.turn === 6, "confirmed retry")
    expect(calls[5]).toEqual(calls[4]!)
    finish(6)
    await until(t, () => !chat.running, "last reply")
    expect(chat.queue.count).toBe(0)
    expect(chat.entries.filter(e => e.kind === "user").map(e => e.text)).toEqual(["initial", "/orchestrate inspect | verify", "last"])
  })

  test("message queue does not follow a failed reply with an automatic request", async () => {
    const userSettings = fakeAgent("cat >> sent; while [ ! -f release ]; do sleep 0.03; done; exit 1")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await input.typeText("fail")
    input.pressEnter()
    await input.typeText("later")
    input.pressEnter()
    await shows(t, "Queue 1")
    await input.typeText("/queue")
    input.pressEnter()
    await shows(t, "Message Queue")
    input.pressArrow("down")
    writeFileSync(join(root, "release"), "")
    await until(t, f => f.includes("Pause") && !chat.running, "the failure while Pause is selected")
    input.pressEnter()
    await shows(t, "Queue paused 1")
    await input.typeText("another")
    input.pressEnter()
    await shows(t, "Queue paused 2")
    expect(chat.running).toBeNull()
    expect(chat.queue.items.map(item => item.prompt)).toEqual(["later", "another"])
    expect(readFileSync(join(root, "sent"), "utf8").trim()).toBe("fail")
    const at = locate(await shows(t, "Queue paused 2"), "Queue paused 2")
    await t.mockMouse.click(at.x, at.y)
    await shows(t, "Resume Queue")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "Send Now")
    input.pressArrow("down")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => !chat.running && chat.queue.count === 1, "send one message from the paused queue")
    expect(chat.queue.paused).toBe(true)
    expect(chat.queue.items[0]?.prompt).toBe("later")
    expect(readFileSync(join(root, "sent"), "utf8").trim()).toMatch(/^fail\s*another$/)
  })

  test("a rejected request retains the full multiline draft and the next accepted turn sends it just once with attachments", async () => {
    const userSettings = fakeAgent("cat > quoted-input; echo quoted-response")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, server } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    const { mockInput: input } = t
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method === "agents/send") throw new Error("quote-send-rejected")
      return call(method as never, params)
    }) as typeof server.client.call
    chat.input.set("> first\n> second\n\n")
    await input.typeText("my question")
    input.pressEnter()
    await shows(t, "quote-send-rejected")
    expect(chat.input.text).toBe("> first\n> second\n\nmy question")
    expect(chat.entries).toHaveLength(0)
    server.client.call = call
    await input.pasteBracketedText(join(root, "notes.txt"))
    await shows(t, "notes.txt")
    input.pressEnter()
    await shows(t, "Send file contents")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "quoted-response")
    expect(chat.input.empty).toBe(true)
    expect(chat.files.count).toBe(0)
    const message = "> first\n> second\n\nmy question"
    expect(chat.entries[0]).toMatchObject({ kind: "user", text: "[notes.txt]\n" + message })
    const payload = readFileSync(join(root, "quoted-input"), "utf8")
    expect(payload).toContain("hello")
    expect(payload).toContain(message)
    expect(chat.describe("next question")).toBe("next question")
  })

  test("selecting dollar skills and at-files expands only the confirmed turn and keeps private text out of history", async () => {
    const userSettings = fakeAgent("cat > received-reference; echo reference-ok")
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, wb, config } = await setup(undefined, { home: true, size: wide, userSettings, projectChats,
      files: { ".agents/skills/check-code/SKILL.md": "Explicitly selected instructions", "src/topic.ts": "Reference body only" } })
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("Review $chec")
    await shows(t, "$check-code")
    input.pressTab()
    await until(t, () => chat.files.count === 1, "accept skill")
    expect(chat.input.text).toBe("Review $check-code ")
    await input.typeText("@topic")
    // The unfiltered list already contains this file at a different row.
    const results = await until(t, frame => frame.includes("Review $check-code @topic") &&
      frame.includes("@topic.ts"), "the filtered file list for @topic")
    const at = locate(results, "@topic.ts")
    await t.mockMouse.click(at.x, at.y)
    await until(t, () => chat.files.count === 2, "accept reference")
    expect(chat.input.text).toBe("Review $check-code @src/topic.ts ")
    input.pressEnter()
    await shows(t, "Send the selected skill")
    input.pressEnter()
    await until(t, f => !f.includes("Send the selected skill"), "cancel skill send")
    expect(existsSync(join(root, "received-reference"))).toBe(false)
    input.pressEnter()
    await shows(t, "Send the selected skill")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "reference-ok")
    const request = readFileSync(join(root, "received-reference"), "utf8")
    expect(request).toContain("Explicitly selected instructions")
    expect(request).toContain("Reference body only")
    expect(request).toEndWith("Review $check-code @src/topic.ts")
    expect(request).not.toContain(root)
    wb.destroy()
    const dir = join(config, "history")
    const history = readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")
    expect(history).toContain("$check-code @src/topic.ts")
    expect(history).not.toContain("Explicitly selected instructions")
    expect(history).not.toContain("Reference body only")
  })

  test("a pending file search retires the previous click targets before displaying the new results", async () => {
    const { t, server } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    await t.mockInput.typeText("@")
    await shows(t, "@a.rs")
    const pending = Promise.withResolvers<void>()
    const call = server.client.call.bind(server.client)
    let searching = false
    server.client.call = (async (method: string, params: never) => {
      if (method === "files/search") {
        searching = true
        await pending.promise
      }
      return call(method as never, params)
    }) as typeof server.client.call
    try {
      await t.mockInput.typeText("a")
      await until(t, () => searching, "search for @a started")
      await t.renderOnce()
      expect(t.captureCharFrame()).not.toContain("@a.rs")
    } finally {
      pending.resolve()
    }
    const target = locate(await shows(t, "@a.rs"), "@a.rs")
    await t.mockMouse.click(target.x, target.y)
    await shows(t, "1 @a.rs")
  })

  test("cancelled references, email, shell variables and pasted tokens remain literal", async () => {
    const userSettings = fakeAgent("cat > literal-reference; echo plain-ok")
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings,
      files: { ".agents/skills/check-code/SKILL.md": "Unused instructions", "notes.md": "not attached" } })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("email@example.org $HOME @notes")
    await shows(t, "@notes.md")
    input.pressEscape()
    await input.pasteBracketedText(" $check-code")
    await shows(t, "email@example.org $HOME @notes $check-code")
    input.pressEnter()
    await shows(t, "plain-ok")
    expect(readFileSync(join(root, "literal-reference"), "utf8")).toBe("email@example.org $HOME @notes $check-code")
  })

  test("SSH chats keep skill and file markers literal without probing the client machine", async () => {
    const remote = { host: "example", path: "" }
    const { t, server } = await setup(undefined, { home: true, size: wide, remote, files: { "private.txt": "not read" } })
    const call = server.client.call.bind(server.client)
    let searches = 0
    server.client.call = ((method: string, params: never) => {
      if (method === "files/search") searches++
      return call(method as never, params)
    }) as typeof server.client.call
    await shows(t, "What would you like")
    await t.mockInput.typeText("$pri @pri")
    expect(await shows(t, "$pri @pri")).not.toContain("private.txt")
    expect(searches).toBe(0)
  })

  test("restricted workspaces do not list or attach project skills or references", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, trusted: false, projectChats,
      files: { ".agents/skills/private/SKILL.md": "not read", "private.txt": "not read" } })
    await shows(t, "What would you like")
    await t.mockInput.typeText("$pri @pri")
    expect(await shows(t, "$pri @pri")).not.toContain("private")
    expect(projectChats.get(root)!.active.files.count).toBe(0)
  })

  test("text file attachments require confirmation and only display file names in chat history", async () => {
    const userSettings = fakeAgent("grep -q inside-fixture || exit 1; echo file-confirmed")
    const { t, root, wb, config } = await setup(undefined, { home: true, size: wide, userSettings, files: { "notes.md": "inside-fixture" } })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.pasteBracketedText(join(root, "notes.md"))
    await shows(t, "notes.md")
    await input.typeText("check notes")
    input.pressEnter()
    await shows(t, "Send file contents")
    input.pressEnter()
    await until(t, f => f.includes("notes.md") && !f.includes("Send file contents"), "cancel and retain the attachment")
    input.pressEnter()
    await shows(t, "Send file contents")
    input.pressArrow("down")
    input.pressEnter()
    const sent = await shows(t, "file-confirmed")
    expect(sent).not.toContain("inside-fixture")
    wb.destroy()
    const dir = join(config, "history")
    const history = readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")
    expect(history).toContain("notes.md")
    expect(history).not.toContain("inside-fixture")
    expect(history).not.toContain(root)
  })

  test("workspace Markdown keeps a docked toolbar below the reader while the chat is hidden", async () => {
    const { t } = await setup(undefined, { home: true, size: wide, files: { "guide.md": "# Guide\n" },
      userSettings: JSON.stringify({ "workbench.chatAppearance": { toolbar: "dock", dockSize: 3 } }) })
    const home = await shows(t, "What would you like")
    const gear = locate(home, "⚙")
    expect(gear.y).toBeGreaterThan(wide.height - 6)
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("guide.md")
    await shows(t, "guide.md")
    t.mockInput.pressEnter()
    const reader = await shows(t, "Guide")
    expect(reader).toContain("Edit")
    expect(locate(reader, "⚙").y).toBe(gear.y)
    expect(locate(reader, "⚙").x).toBeLessThan(gear.x)
    t.mockInput.pressEscape()
    expect(locate(await shows(t, "What would you like"), "⚙")).toEqual(gear)
  })

  test("chat and Markdown share a workspace without sending keystrokes to both editors", async () => {
    const e = await setup(undefined, { home: true, size: wide, files: { "doc.md": "# Team plan\n" } })
    const { t } = e
    await shows(t, "What would you like")
    await t.mockInput.typeText("chat draft")
    await shows(t, "chat draft")
    await menu(t, "Markdown")
    const file = locate(await shows(t, "doc.md"), "doc.md")
    await t.mockMouse.click(file.x, file.y)
    const preview = await shows(t, "Team plan")
    expect(preview).not.toContain("chat draft")
    const chat = locate(preview, "Chat")
    await t.mockMouse.click(chat.x, chat.y)
    await shows(t, "chat draft")
    await t.mockInput.typeText(" here")
    const both = await shows(t, "chat draft here")
    expect(locate(both, "Team plan").x).toBeGreaterThan(locate(both, "chat draft").x)
    t.resize(71, 36)
    const stack = await shows(t, "Team plan")
    expect(locate(stack, "Team plan").y).toBeGreaterThan(locate(stack, "chat draft").y)
    t.resize(wide.width, wide.height)
    t.mockInput.pressKey("l", { ctrl: true })
    await until(t, f => f.includes("Team plan") && !f.includes("chat draft"), "document focus")
    t.mockInput.pressEnter()
    await t.mockInput.typeText("unsaved")
    await shows(t, "unsaved")
    t.mockInput.pressKey("l", { ctrl: true })
    await shows(t, "chat draft here")
    const pending = e.wb.confirmLeave()
    await shows(t, "Don't Save")
    t.mockInput.pressEscape()
    expect(await pending).toBe(false)
    await shows(t, "unsaved")
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Saved doc.md")
    t.mockInput.pressEscape()
    await shows(t, "chat draft here")
    expect(readFileSync(join(e.root, "doc.md"), "utf8")).toContain("unsaved")
  })

  test("workspace Markdown opens from the menu, edits, saves and protects a modified file on quit", async () => {
    const e = await setup(undefined, { home: true, size: wide, files: { "spec.md": "# Read this\n" } })
    const { t, root } = e
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("my chat draft")
    await shows(t, "my chat draft")
    await menu(t, "Markdown")
    await shows(t, "spec.md")
    await input.typeText("spec.md")
    input.pressEnter()
    const preview = await shows(t, "Read this")
    expect(preview).not.toContain("EXPLORER")
    const edit = locate(preview, "Edit")
    await t.mockMouse.click(edit.x, edit.y)
    await shows(t, "Open Preview")
    input.pressKey("a", { ctrl: true })
    await input.pasteBracketedText("# Saved here\n\nNew text")
    await shows(t, "New text")
    input.pressKey("s", { ctrl: true })
    await shows(t, "Saved spec.md")
    expect(readFileSync(join(root, "spec.md"), "utf8")).toBe("# Saved here\n\nNew text")
    await input.typeText(" extra")
    await shows(t, "New text extra")
    input.pressKey("q", { ctrl: true })
    await shows(t, "Don't Save")
    expect(e.quits).toBe(0)
    input.pressEscape()
    await until(t, f => f.includes("Open Preview") && !f.includes("Don't Save"), "cancel quit")
    input.pressEscape()
    await shows(t, "Don't Save")
    input.pressArrow("right")
    input.pressEnter()
    await shows(t, "my chat draft")
    expect(e.quits).toBe(0)
    input.pressKey("p", { ctrl: true })
    await input.typeText("spec.md")
    await shows(t, "spec.md")
    input.pressEnter()
    const saved = await shows(t, "Saved here")
    expect(saved).not.toContain("extra")
    expect(saved).not.toContain("EXPLORER")
    input.pressEnter()
    await shows(t, "Open Preview")
    await input.typeText("new")
    input.pressKey("q", { ctrl: true })
    await shows(t, "Don't Save")
    input.pressEnter()
    await until(t, () => e.quits === 1, "quit after saving the document")
    expect(readFileSync(join(root, "spec.md"), "utf8")).toContain("new")
  })

  test("/plan is per chat, enforces read-only turns and hands off the plan without auto-executing it", async () => {
    const cli = join(tempDir("vstui-plan-"), "codex")
    writeFileSync(cli, `#!/bin/sh
printf '%s\\n' "$*" >> args
cat > latest
echo '{"type":"thread.started","thread_id":"plan-session"}'
case "$*" in
  *read-only*) text='Review step';;
  *) text='Regular reply';;
esac
printf '{"type":"item.completed","item":{"type":"agent_message","text":"%s"}}\\n' "$text"
`, { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "codex", "agents.codex.path": cli })
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("/plan")
    await shows(t, "Toggle Plan Mode")
    input.pressEnter()
    await shows(t, "Plan Mode")
    expect(existsSync(join(root, "args"))).toBe(false)
    await input.typeText("outline cache")
    input.pressEnter()
    await shows(t, "Review step")
    expect(readFileSync(join(root, "latest"), "utf8")).toContain("Do not implement")
    const argv = () => readFileSync(join(root, "args"), "utf8").trim().split("\n")
    expect(argv()[0]).toContain("--sandbox read-only")
    input.pressKey("n", { ctrl: true })
    const empty = await shows(t, "What would you like")
    expect(empty).not.toContain("Plan Mode")
    const previous = locate(empty, "outline cache")
    await t.mockMouse.click(previous.x, previous.y)
    await shows(t, "Review step")
    await input.typeText("/plan off")
    input.pressEnter()
    await shows(t, "Plan mode off")
    expect(argv()).toHaveLength(1)
    await input.typeText("implement")
    input.pressEnter()
    await shows(t, "Regular reply")
    expect(argv()[1]).not.toContain("resume")
    expect(argv()[1]).toContain("workspace-write")
    expect(readFileSync(join(root, "latest"), "utf8")).toContain("Review step")
    await input.typeText("/plan review tests")
    input.pressEnter()
    await until(t, () => argv().length === 3 && readFileSync(join(root, "latest"), "utf8").endsWith("review tests"), "plan with goal")
    expect(argv()[2]).toContain("--sandbox read-only")
  })

  test("parallel workers overlap in isolated sessions, then the coordinator receives their ordered results", async () => {
    const cli = join(tempDir("vstui-team-"), "codex")
    writeFileSync(cli, `#!/bin/sh
[ "$1" = exec ] || exit 1
prompt=$(cat)
case "$prompt" in
  *"independent read-only worker"*)
    case "$*" in *"--sandbox read-only"*) ;; *) exit 1;; esac
    case "$prompt" in *"first task"*) who=one; other=two;; *) who=two; other=one;; esac
    touch "$who.ready"
    count=0
    while [ ! -f "$other.ready" ] && [ "$count" -lt 100 ]; do count=$((count+1)); sleep 0.02; done
    [ -f "$other.ready" ] || exit 1
    echo '{"type":"thread.started","thread_id":"isolated-worker"}'
    ;;
  *)
    printf '%s' "$prompt" > report.txt
    printf '%s' "$*" > coordinator.args
    who=combined
    ;;
esac
printf '{"type":"item.completed","item":{"type":"agent_message","text":"result-%s"}}\\n' "$who"
`, { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "codex", "agents.codex.path": cli })
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await t.mockInput.typeText("/parallel first task | other task")
    t.mockInput.pressEnter()
    const frame = await shows(t, "result-two")
    expect(frame).toContain("result-one")
    expect(existsSync(join(root, "report.txt"))).toBe(false)
    await t.mockInput.typeText("/orchestrate first task | other task")
    t.mockInput.pressEnter()
    await shows(t, "result-combined")
    const grouped = await shows(t, "Projects")
    const worker = locate(grouped, "✓  other task")
    await t.mockMouse.click(worker.x + 3, worker.y)
    const inspected = await shows(t, "▾ Subagents")
    expect(inspected.match(/result-two/g)).toHaveLength(2)
    expect(inspected).toContain("result-combined")
    const report = readFileSync(join(root, "report.txt"), "utf8")
    expect(report).toContain("result-one")
    expect(report.indexOf("result-two")).toBeGreaterThan(report.indexOf("result-one"))
    expect(readFileSync(join(root, "coordinator.args"), "utf8")).not.toContain("isolated-worker")
  })

  test("OpenCode workers run as the read-only agent: /parallel needs no confirmation, /orchestrate confirms its final turn", async () => {
    const cli = join(tempDir("vstui-team-oc-"), "opencode")
    writeFileSync(cli, `#!/bin/sh
prompt=$(cat)
case "$prompt" in
  *"independent read-only worker"*)
    case "$*" in *"--agent vstui-worker"*) ;; *) exit 1;; esac
    case "$OPENCODE_CONFIG_CONTENT" in *'"*":"deny"'*) ;; *) exit 1;; esac
    case "$prompt" in *"first task"*) who=one;; *) who=two;; esac
    ;;
  *)
    printf '%s' "$*" > coordinator.args
    who=combined
    ;;
esac
printf '{"type":"text","sessionID":"ses_%s","part":{"type":"text","text":"oc-%s"}}\\n' "$who" "$who"
`, { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "opencode", "agents.opencode.path": cli })
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await t.mockInput.typeText("/parallel first task | other task")
    t.mockInput.pressEnter()
    const frame = await shows(t, "oc-two")
    expect(frame).toContain("oc-one")
    expect(frame).not.toContain("Allow unrestricted actions")
    await t.mockInput.typeText("/orchestrate first task | other task")
    t.mockInput.pressEnter()
    await shows(t, "Allow unrestricted actions for this turn?")
    expect(existsSync(join(root, "coordinator.args"))).toBe(false)
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "oc-combined")
    expect(readFileSync(join(root, "coordinator.args"), "utf8")).not.toContain("--agent")
  })

  test("Antigravity workers run with deny rules", async () => {
    const cli = join(tempDir("vstui-team-agy-"), "agy")
    writeFileSync(cli, `#!/bin/sh
prompt=$(cat)
case "$*" in *'"deny":["write_file(*)","command(*)'*) ;; *) exit 1;; esac
case "$prompt" in *"first task"*) who=one;; *) who=two;; esac
printf '{"event":"result","result":{"status":"SUCCESS","conversation_id":"c-%s","response":"agy-%s"}}\\n' "$who" "$who"
`, { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "antigravity", "agents.antigravity.path": cli })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await t.mockInput.typeText("/parallel first task | other task")
    t.mockInput.pressEnter()
    const frame = await shows(t, "agy-two")
    expect(frame).toContain("agy-one")
  })

  test("a custom command cannot start workers", async () => {
    const userSettings = JSON.stringify({ "agents.provider": "custom", "agents.customCommand": ["sh", "-c", "touch changed"] })
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await t.mockInput.typeText("/parallel first task | other task")
    t.mockInput.pressEnter()
    await shows(t, "Workers require Claude Code, Codex, Antigravity or OpenCode.")
    expect(existsSync(join(root, "changed"))).toBe(false)
  })

  test("workspace image paste sends the selected bytes to Codex and saves only a file name in history", async () => {
    const cli = join(tempDir("vstui-image-"), "codex")
    const answer = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "image confirmed" } })
    writeFileSync(cli, "#!/bin/sh\ncat >/dev/null\n[ \"$2\" = -i ] && cmp \"$3\" photo.png || exit 1\necho '" + answer + "'\n", { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "codex", "agents.codex.path": cli })
    const { t, config, root, wb } = await setup(undefined, { home: true, size: wide, userSettings })
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAALSURBVAiZY2BABwAAEgABb/pjtwAAAABJRU5ErkJggg=="
    writeFileSync(join(root, "photo.png"), Buffer.from(png, "base64"))
    const before = await shows(t, "What would you like")
    const imagePath = join(root, "photo.png")
    await t.mockInput.pasteBracketedText(imagePath)
    const attached = await shows(t, "photo.png")
    // The project path may already fit in the sidebar on Linux.
    expect(attached).not.toContain(imagePath)
    expect(attached.split(root)).toHaveLength(before.split(root).length)
    t.mockInput.pressEnter()
    await shows(t, "image confirmed")
    wb.destroy()
    const dir = join(config, "history")
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const history = readFileSync(join(dir, files[0]!), "utf8")
    expect(history).toContain("photo.png")
    expect(history).not.toContain(root)
    expect(history).not.toContain(png)
  })

  test("agent workspace changes the interface font scale and resets it without changing the icon style", async () => {
    const { t, config } = await setup(undefined, {
      home: true, size: wide, userSettings: JSON.stringify({ "workbench.chatAppearance": { iconStyle: "folded" } }),
    })
    const appearance = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.chatAppearance"]
    const open = async () => {
      const gear = locate(await shows(t, "⚙"), "⚙")
      await t.mockMouse.click(gear.x, gear.y)
      const label = locate(await shows(t, "Font"), "Font")
      await t.mockMouse.click(label.x, label.y)
      await shows(t, "Font Family")
    }
    await open()
    await t.mockInput.typeText("Font Size")
    t.mockInput.pressEnter()
    await shows(t, "120%")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("120%") && appearance().fontScale === 105, "font scale saved")
    expect(appearance()).toEqual({ iconStyle: "folded", fontScale: 105 })
    await open()
    await t.mockInput.typeText("Use Theme Font")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("Use Theme Font") && appearance().fontScale === undefined, "theme font restored")
    expect(appearance()).toEqual({ iconStyle: "folded" })
  })

  test("agent workspace splits independent drafts, focuses by click, stacks on resize and confirms closing", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    await t.mockInput.typeText("left draft")
    await menu(t, "Split Chat")
    await until(t, f => f.includes("left draft") && f.includes("What would you like"), "split with empty second chat")
    await t.mockInput.typeText("right draft")
    const both = await shows(t, "right draft")
    const left = locate(both, "left draft")
    const right = locate(both, "right draft")
    expect(left.x).toBeLessThan(right.x)
    await t.mockMouse.click(left.x, left.y)
    await t.mockInput.typeText(" typed")
    expect(await shows(t, "left draft typed")).toContain("right draft")
    t.resize(78, 32)
    const stacked = await until(t, f => f.includes("right draft") && f.includes("left draft typed") &&
      locate(f, "left draft typed").y < locate(f, "right draft").y, "stacked drafts")
    expect(locate(stacked, "left draft typed").x).toBe(locate(stacked, "right draft").x)
    t.resize(wide.width, wide.height)
    await menu(t, "Single View")
    await until(t, f => f.includes("left draft typed") && !f.includes("right draft"), "single pane")
    t.mockInput.pressKey("\x1b[6;5~") // Ctrl+PageDown
    await shows(t, "right draft")
    t.mockInput.pressKey("w", { ctrl: true })
    await shows(t, "Close this chat")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("Close this chat") && f.includes("right draft"), "canceled close")
    t.mockInput.pressKey("w", { ctrl: true })
    await shows(t, "Close this chat")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    expect(await shows(t, "left draft typed")).not.toContain("right draft")
  })

  test("dragging a tab moves panes, swaps the center and preserves drafts and the axis after resize", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, f => !f.includes("Projects"), "hide project sidebar")
    await t.mockInput.typeText("original draft")
    await shows(t, "original draft")
    await tabAction(t, "Add Pane")
    const options = await shows(t, "Terminal")
    for (const item of ["←  Left", "→  Right", "↑  Up", "↓  Down"]) expect(options).not.toContain(item)
    t.mockInput.pressEnter()
    await shows(t, "What would you like")
    await t.mockInput.typeText("second draft")

    const order = (axis: "x" | "y", earlier: string, later: string) =>
      until(t, frame => frame.includes(earlier) && frame.includes(later) &&
        !frame.includes("Single View") && locate(frame, earlier)[axis] < locate(frame, later)[axis],
        earlier + " before " + later + " on " + axis)
    const change = async (label: string) => tabAction(t, label)
    const drag = async (x: number, y: number) => {
      const f = await shows(t, "second draft")
      const row = headerRow(f)
      const from = f.split("\n")[row]!.indexOf("Tab 1")
      expect(from).toBeGreaterThan(0)
      await t.mockMouse.drag(from + 2, row, x, y)
    }
    await order("x", "original draft", "second draft")
    await drag(36, 15)
    await order("x", "second draft", "original draft")
    await drag(110, 27)
    await order("y", "original draft", "second draft")
    await t.mockInput.typeText(" typed")
    await shows(t, "second draft typed")
    t.resize(wide.width, 17)
    await order("x", "original draft", "second draft typed")
    t.resize(wide.width, wide.height)
    await order("y", "original draft", "second draft typed")
    await drag(10, 9)
    await order("x", "second draft typed", "original draft")
    t.resize(52, wide.height)
    await order("y", "second draft typed", "original draft")
    t.resize(52, 17)
    await until(t, frame => frame.includes("second draft typed") && !frame.includes("original draft"), "only the focused pane fits")
    t.resize(wide.width, wide.height)
    await order("x", "second draft typed", "original draft")
    await drag(109, 4)
    const stacked = await order("y", "second draft typed", "original draft")
    const bottom = locate(stacked, "original draft")
    await t.mockMouse.click(bottom.x, bottom.y)
    await t.mockInput.typeText(" active")
    await shows(t, "original draft active")
    await change("Single View")
    await until(t, frame => frame.includes("original draft active") && !frame.includes("second draft"), "one focused draft")
    t.mockInput.pressKey("\x1b[92;5u") // Ctrl+backslash, with the previous manual direction cleared.
    await order("x", "original draft active", "second draft typed")
  })

  for (const [label, axis] of [["Add Pane to the Right…", "x"], ["Add Pane Below…", "y"]] as const) {
    test("a right click on a pane adds an agent beside it in the same tab: " + label, async () => {
      const projectChats: WorkbenchOptions["projectChats"] = new Map()
      const { t, root } = await setup(undefined, { home: true, size: { width: 172, height: 50 }, projectChats })
      await shows(t, "What would you like")
      const sessions = projectChats.get(root)!
      const first = sessions.active
      await t.mockInput.typeText("older draft")
      await menu(t, "Split Chat")
      await shows(t, "What would you like")
      const target = sessions.active
      await t.mockInput.typeText("target draft")
      // The right click focuses the pane under the pointer first.
      const older = locate(await shows(t, "target draft"), "older draft")
      await t.mockMouse.click(older.x, older.y, 2)
      await shows(t, label)
      expect(sessions.active).toBe(first)
      t.mockInput.pressEscape()
      const anchor = locate(await until(t, f => !f.includes(label), "menu closed"), "target draft")
      await t.mockMouse.click(anchor.x, anchor.y, 2)
      const menuFrame = await shows(t, label)
      expect(sessions.active).toBe(target)
      expect(locate(menuFrame, label).y).toBeGreaterThan(anchor.y)
      const row = locate(menuFrame, label)
      await t.mockMouse.click(row.x, row.y)
      await shows(t, "Codex")
      await t.mockInput.typeText("Codex")
      t.mockInput.pressEnter()
      await until(t, () => sessions.active !== target, "new agent focused")
      expect(sessions.active.providerId).toBe("codex")
      expect(sessions.active.tab).toBe(first.tab)
      expect(sessions.tabs).toHaveLength(1)
      await t.mockInput.typeText("new draft")
      const frame = await shows(t, "new draft")
      const original = locate(frame, "older draft")
      const added = locate(frame, "new draft")
      const kept = locate(frame, "target draft")
      expect(original.x).toBeLessThan(Math.min(kept.x, added.x))
      expect(added[axis]).toBeGreaterThan(kept[axis])
    })
  }

  test("dragging a pane's title row moves it to an edge, swaps it in the center, and × closes it", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: { width: 172, height: 50 }, projectChats })
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    await t.mockInput.typeText("left draft")
    await menu(t, "Split Chat")
    await shows(t, "What would you like")
    await t.mockInput.typeText("right draft")
    const order = (axis: "x" | "y", earlier: string, later: string) =>
      until(t, frame => frame.includes(earlier) && frame.includes(later) && locate(frame, earlier)[axis] < locate(frame, later)[axis],
        earlier + " before " + later + " on " + axis)
    const titles = () => {
      const rows = t.captureCharFrame().split("\n")
      return rows.flatMap((row, y) => [...row.matchAll(/New Chat +⋯  ×/g)].map(m => ({ x: m.index!, y })))
    }
    const frame = await order("x", "left draft", "right draft")
    const [left, right] = titles()
    expect(left).toBeDefined()
    expect(right!.x).toBeGreaterThan(left!.x)
    const target = locate(frame, "left draft")
    // Center: the panes trade places.
    await t.mockMouse.drag(right!.x + 2, right!.y, target.x + 4, target.y - 12)
    await order("x", "right draft", "left draft")
    // The bottom edge of the other pane: the dragged pane goes under it.
    const now = titles()
    const bottom = locate(t.captureCharFrame(), "right draft")
    await t.mockMouse.drag(now[1]!.x + 2, now[1]!.y, bottom.x + 4, 46)
    await order("y", "right draft", "left draft")
    expect(sessions.chats).toHaveLength(2)
    // The title row's × closes that pane only.
    const rows = t.captureCharFrame().split("\n")
    const y = rows.findIndex((row, i) => i > 4 && /New Chat +⋯  ×/.test(row))
    await t.mockMouse.click(rows[y]!.lastIndexOf("×"), y)
    await shows(t, "Close this chat and discard its draft?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, () => sessions.chats.length === 1, "one pane left")
  })

  test("canceling Add Pane leaves the tab intact and retrying creates a fresh agent even with hidden chats", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    await t.mockInput.typeText("hidden draft")
    await menu(t, "Split Chat")
    await shows(t, "What would you like")
    const current = sessions.active
    await t.mockInput.typeText("keep me")
    await menu(t, "Single View")
    await until(t, f => !f.includes("hidden draft") && f.includes("keep me"), "one pane")
    const choose = async () => {
      await tabAction(t, "Add Pane")
      await shows(t, "Codex")
      await t.mockInput.typeText("Codex")
    }
    await choose()
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Add Pane") && f.includes("keep me"), "cancel")
    expect(sessions.active).toBe(current)
    expect(sessions.chats).toHaveLength(2)
    await choose()
    t.mockInput.pressEnter()
    const frame = await shows(t, "What would you like")
    expect(frame).toContain("keep me")
    expect(frame).not.toContain("hidden draft")
    expect(sessions.members(current)).toHaveLength(3)
    expect(sessions.active.providerId).toBe("codex")
  })

  test("Tabs lists the panes of the tab first and adds a pane without asking for a direction", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    await t.mockInput.typeText("bottom")
    await menu(t, "Tabs")
    const single = await shows(t, "Add Pane…")
    for (const gone of ["Next Tab", "Previous Tab", "Close Agent", "Split Chat…", ">_  Terminal"]) expect(single).not.toContain(gone)
    expect(single).toMatch(/Terminal +Ctrl\+`/)
    await t.mockInput.typeText("Add Pane")
    t.mockInput.pressEnter()
    const kinds = await shows(t, "Terminal")
    expect(kinds).not.toContain("←  Left")
    t.mockInput.pressEnter()
    await shows(t, "Agents 2")
    await t.mockInput.typeText("top draft")
    await menu(t, "Tabs")
    const grouped = await shows(t, "Tab 1 · 2")
    expect(grouped).toContain("Rename Tab")
    expect(grouped).toContain("Active")
    t.mockInput.pressEnter()
    await t.mockInput.typeText(" draft")
    expect(await shows(t, "bottom draft")).toContain("top draft")
  })

  test("Antigravity manual sign-in uses the configured executable and refreshes its quota on success", async () => {
    const cli = join(tempDir("vstui-agy-login-"), "fake agy")
    const usage = JSON.stringify({ status: "SUCCESS", response: "Gemini Models\tWeekly Limit Remaining\t42%\t2099-12-15T07:45:43Z" })
    writeFileSync(cli, `#!/bin/sh
set -eu
case "$*" in
  "login --no-browser")
    echo "Enter test code"
    read -r answer
    [ "$answer" = "fake-code" ]
    touch "$0.login" ;;
  "usage --json")
    [ -f "$0.login" ]
    printf '%s' '${usage}'
    touch "$0.usage" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
    const userSettings = JSON.stringify({ "agents.antigravity.path": cli })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await menu(t, "Provider Accounts")
    await shows(t, "Search providers and accounts")
    await t.mockInput.typeText("Antigravity")
    t.mockInput.pressEnter()
    await shows(t, "--no-browser")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Enter test code")
    expect(existsSync(cli + ".usage")).toBe(false)
    await t.mockInput.typeText("fake-code")
    t.mockInput.pressEnter()
    await until(t, () => existsSync(cli + ".usage"), "quota queried with the same CLI after sign-in")
    await shows(t, "Search providers and accounts")
    await t.mockInput.typeText("Antigravity")
    await shows(t, "58%")
  })

  test("Antigravity browser sign-in reports an unsuccessful exit without querying usage", async () => {
    const cli = join(tempDir("vstui-agy-login-"), "fake agy")
    writeFileSync(cli, '#!/bin/sh\n[ "$*" = login ] || touch "$0.unexpected"\nexit 1\n', { mode: 0o700 })
    const userSettings = JSON.stringify({ "agents.antigravity.path": cli })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await menu(t, "Provider Accounts")
    await shows(t, "Search providers and accounts")
    await t.mockInput.typeText("Antigravity")
    t.mockInput.pressEnter()
    await shows(t, "--no-browser")
    t.mockInput.pressEnter()
    await shows(t, "Sign-in failed.")
    expect(existsSync(cli + ".unexpected")).toBe(false)
  })

  test("Antigravity and OpenCode custom models reach their own CLI and get the earlier conversation once", async () => {
    const bin = tempDir("vstui-cli-providers-")
    const cli = (name: string, event: unknown) => {
      const path = join(bin, name)
      writeFileSync(path, "#!/bin/sh\nprintf '%s\\n' \"$@\" > cli-args\ncat > cli-message\necho '" + JSON.stringify(event) + "'\n", { mode: 0o700 })
      return path
    }
    const userSettings = agentPaths({
      antigravity: cli("fake agy", { event: "result", result: { conversation_id: "test-agy", status: "SUCCESS", response: "gemini-response" } }),
      opencode: cli("fake opencode", { type: "text", sessionID: "ses_1", part: { type: "text", text: "opencode-response" } }),
    })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const input = t.mockInput
    await shows(t, "Claude Code  ▾")
    const chat = projectChats.get(root)!.active
    for (const [name, model, response] of [
      ["Antigravity", "Gemini Pro (High)", "gemini-response"],
      ["OpenCode", "vendor/org/model#high", "opencode-response"],
    ] as const) {
      input.pressKey("u", { ctrl: true })
      await shows(t, "Provider Accounts")
      await input.typeText(name)
      input.pressEnter()
      const label = name + "  ▾"
      const at = locate(await shows(t, label), label)
      await t.mockMouse.click(at.x, at.y)
      await shows(t, name + " · Default")
      await input.typeText("custom " + name)
      input.pressEnter()
      await until(t, f => f.includes("Model ID") && !f.includes("Custom ·"), "manual model input")
      await input.typeText(model)
      input.pressEnter()
      await until(t, () => chat.options.model === model, "model selection applied")
      expect(chat.provider).toBe(name)
      await input.typeText("test " + name)
      input.pressEnter()
      if (name === "OpenCode") {
        await shows(t, "Allow unrestricted actions for this turn?")
        input.pressEnter()
        await until(t, f => !f.includes("Allow unrestricted actions"), "cancel OpenCode by default")
        expect(chat.input.text).toBe("test OpenCode")
        expect(readFileSync(join(root, "cli-message"), "utf8")).not.toContain("test OpenCode")
        input.pressEnter()
        await shows(t, "Allow unrestricted actions for this turn?")
        input.pressArrow("down")
        input.pressEnter()
      }
      await shows(t, response)
      await until(t, () => !chat.running, "CLI finished")
      const args = readFileSync(join(root, "cli-args"), "utf8")
      expect(args).toContain("--model\n" + model + "\n")
      expect(args).not.toMatch(/--session|--conversation|--approval|--effort/)
      const message = readFileSync(join(root, "cli-message"), "utf8")
      expect(message).toContain("test " + name)
      if (name === "OpenCode") expect(message).toContain('{"role":"assistant","text":"gemini-response"}')
      else expect(message).not.toContain("Restored conversation")
    }
  })

  test("using an agent checks its CLI once and marks the composer without opening the picker", async () => {
    const cli = join(tempDir("vstui-provider-notice-"), "claude")
    const answer = { type: "assistant", message: { content: [{ type: "text", text: "agent response" }] } }
    writeFileSync(cli, [
      "#!/bin/sh", 'if [ "$*" = --version ]; then echo 2.1.9; exit 0; fi',
      "cat >/dev/null", "echo '" + JSON.stringify(answer) + "'",
    ].join("\n"), { mode: 0o755 })
    const checks: string[] = []
    const providerUpdates = new ProviderUpdates(async provider => {
      checks.push(provider)
      return "2.1.10"
    })
    const userSettings = JSON.stringify({ "agents.claude.path": cli })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings, providerUpdates })
    expect(await shows(t, "Claude Code  ▾")).not.toContain("↑ CLI")
    expect(checks).toBeEmpty()
    await t.mockInput.typeText("hello")
    t.mockInput.pressEnter()
    await shows(t, "agent response")
    await shows(t, "↑ CLI · Claude Code")
    expect(checks).toEqual(["claude"])
  })

  test("a confirmed provider update launches the configured CLI and a new picker reads its new models", async () => {
    const cli = join(tempDir("vstui-provider-update-"), "fixture claude")
    const install = (version: string, model: string) => {
      const message = { type: "control_response", response: { request_id: "models", subtype: "success",
        response: { claude_code_version: version, models: [{ value: "opus", resolvedModel: model }] } } }
      writeFileSync(cli, [
        "#!/bin/sh", 'if [ "$*" = --version ]; then echo "' + version + ' (Claude Code)"; exit 0; fi',
        'case "$*" in *--input-format*) ;; *) exit 1 ;; esac', "cat >/dev/null",
        "echo '" + JSON.stringify(message) + "'",
      ].join("\n"), { mode: 0o755 })
    }
    install("8.0.1", "claude-opus-8-1")
    const commands: TaskTerminalSpec[] = []
    const userSettings = JSON.stringify({
      "agents.claude.path": cli, "agents.codex.path": cli + ".missing",
      "agents.opencode.path": cli + ".missing", "agents.antigravity.path": cli + ".missing",
    })
    const releases: string[] = []
    const providerUpdates = new ProviderUpdates(async provider => {
      releases.push(provider)
      return "8.0.2"
    })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings, providerUpdates, taskTerminal: async spec => {
      commands.push(spec)
      install("8.0.2", "claude-opus-8-2")
      return { id: 1, exited: Promise.resolve(0) }
    } })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("/model")
    input.pressEnter()
    expect(await shows(t, "8.0.1 → 8.0.2")).toContain("Claude Opus 8.1")
    input.pressKey("u", { ctrl: true })
    expect(await shows(t, "Cancel")).toContain("claude update")
    input.pressEnter()
    await until(t, frame => !frame.includes("Cancel"), "cancelled update")
    expect(commands).toBeEmpty()
    await menu(t, "Provider Accounts")
    await shows(t, "Search providers and accounts")
    await shows(t, "↑ 8.0.2")
    await input.typeText("Claude System")
    input.pressEnter()
    expect(await shows(t, "Update Now")).toContain("8.0.1 → 8.0.2")
    await input.typeText("Update")
    input.pressEnter()
    await shows(t, "Cancel")
    expect(commands).toBeEmpty()
    input.pressArrow("down")
    input.pressEnter()
    await until(t, () => commands.length === 1, "confirmed CLI update")
    expect(commands[0]?.command).toEqual([cli, "update"])
    await input.typeText("/model")
    input.pressEnter()
    const frame = await shows(t, "CLI 8.0.2")
    expect(frame).toContain("Claude Opus 8.2")
    expect(frame).not.toContain("Claude Opus 8.1")
    expect(frame).not.toContain("Update Now")
    await until(t, current => releases.length === 2 && !current.includes("↑ CLI"), "fresh version clears the update indicator")
    expect(releases).toEqual(["claude", "claude"])
  })

  test("agent workspace uses a new provider profile for the CLI without moving the previous draft", async () => {
    const cli = join(tempDir("vstui-codex-profile-"), "codex")
    const answer = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "profile confirmed" } })
    writeFileSync(cli, "#!/bin/sh\ncat >/dev/null\n[ -d \"$CODEX_HOME\" ] || exit 1\n" +
      "printf %s \"$CODEX_HOME\" > profile-path\necho '" + answer + "'\n", { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.codex.path": cli })
    const commands: TaskTerminalSpec[] = []
    const { t, config, root } = await setup(undefined, { home: true, size: wide, userSettings, taskTerminal: async spec => {
      commands.push(spec)
      return { id: 1, exited: Promise.resolve(0) }
    } })
    await shows(t, "What would you like")
    await t.mockInput.typeText("personal draft")
    await menu(t, "Provider Accounts")
    await shows(t, "Search providers and accounts")
    await t.mockInput.typeText("Codex Add")
    t.mockInput.pressEnter()
    await shows(t, "Account name")
    await t.mockInput.typeText("Studio")
    t.mockInput.pressEnter()
    await shows(t, "Sign In")
    t.mockInput.pressEnter()
    await until(t, () => commands.length === 1, "login with an isolated profile")
    const file = join(config, "accounts.json")
    const { accounts } = JSON.parse(readFileSync(file, "utf8"))
    const directory = join(realpathSync(config), "accounts", accounts[0].id)
    expect(commands[0]?.command).toEqual([cli, "login"])
    expect(commands[0]?.env?.CODEX_HOME).toBe(directory)
    await menu(t, "Provider Accounts")
    await shows(t, "Search providers and accounts")
    await t.mockInput.typeText("Studio")
    t.mockInput.pressEnter()
    await shows(t, "Use for New Chats")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Codex · Studio  ▾")
    await t.mockInput.typeText("check")
    t.mockInput.pressEnter()
    await shows(t, "profile confirmed")
    expect(readFileSync(join(root, "profile-path"), "utf8")).toEqual(directory)
    expect(JSON.parse(readFileSync(file, "utf8")).active.codex).toBe(accounts[0].id)
    t.mockInput.pressKey("r", { ctrl: true })
    await shows(t, "personal draft")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    expect(await shows(t, "Claude Code  ▾")).toContain("personal draft")
  })

  for (const type of ["light", "dark"] as const) {
    test(`settings suspend the split workspace on a solid ${type} backdrop and restore its cached images and focus`, async () => {
      const preset = themePresets(type).find(p => p.appearance.iconStyle === "cat")!
      const { t } = await setup(undefined, { home: true, size: wide, kitty: true, themes: [preset],
        userSettings: JSON.stringify({ "workbench.colorTheme": preset.name }) })
      await shows(t, "What would you like")
      await t.mockInput.typeText("left draft")
      await menu(t, "Split Chat")
      await until(t, f => f.includes("left draft") && f.includes("What would you like"), "split chats")
      await t.mockInput.typeText("right draft")
      await shows(t, "right draft")
      setRendererCapabilities(t.renderer, { kitty_graphics: true })
      const images = () => {
        const active: ImageRenderable[] = []
        const walk = (node: Renderable) => {
          if (!node.visible) return
          if (node instanceof ImageRenderable && node.source) active.push(node)
          for (const child of node.getChildren()) walk(child as Renderable)
        }
        walk(t.renderer.root)
        return active
      }
      await until(t, () => images().length > 6, "graphical workspace")
      await t.renderOnce()
      const toolbar = images().find(icon => icon.x < 8)!
      const source = toolbar.source
      const backdrop = color(preset.colors["vstui.chat.background"]).toInts()
      const checkBackdrop = async (title: string) => {
        const frame = await shows(t, title)
        expect(frame).not.toContain("left draft")
        expect(frame).not.toContain("right draft")
        expect(frame).not.toContain("Claude Code  ▾")
        await t.renderOnce()
        const cards = images()
        expect(cards).toHaveLength(1)
        const card = cards[0]!
        expect(card.width).toBeLessThan(wide.width)
        const bitmap = card.source as NativeImage
        expect(Array.from(bitmap.raw("rgba8").data.slice(0, 4))).toEqual(backdrop)
        for (const line of t.captureSpans().lines) {
          expect(line.spans[0]!.bg.toInts()).toEqual(backdrop)
          expect(line.spans.at(-1)!.bg.toInts()).toEqual(backdrop)
        }
        await t.renderOnce()
        expect(card.source).toBe(bitmap)
        expect(toolbar.source).toBe(source)
      }
      t.mockInput.pressKey(",", { ctrl: true })
      await checkBackdrop("Theme Colors")
      selectAdvanced(t)
      t.mockInput.pressEnter()
      await checkBackdrop("Search settings")
      t.mockInput.pressEscape()
      const restored = await shows(t, "right draft")
      expect(restored).toContain("left draft")
      expect(images()).toContain(toolbar)
      expect(toolbar.source).toBe(source)
      await t.mockInput.typeText(" restored")
      expect(await shows(t, "right draft restored")).toContain("left draft")
    })
  }

  test("agent workspace settings intercept keys and paste across resizes and restore the draft on Escape", async () => {
    // The extended keyboard protocol distinguishes Ctrl+, from Ctrl+backslash. Graphics stay off.
    const size = { width: wide.width, height: 42 }
    const { t } = await setup(undefined, { home: true, size, kitty: true })
    await shows(t, "What would you like")
    await t.mockInput.typeText("keep this draft")
    await shows(t, "keep this draft")
    t.mockInput.pressKey(",", { ctrl: true })
    const full = await shows(t, "Theme Colors")
    expect(full).toContain("Color Theme")
    expect(full).toContain("General")
    t.resize(52, 8)
    const small = await until(t, f => f.includes("Theme Colors") && !f.includes("General"), "compact settings")
    expect(locate(small, "Theme Colors").x).toBeLessThan(locate(full, "Theme Colors").x)
    t.resize(size.width, size.height)
    await shows(t, "General")
    t.mockInput.pressArrow("left")
    t.mockInput.pressKey("END")
    const general = await shows(t, "Automatic Updates")
    expect(general).not.toContain("Update Now")
    expect(general).toContain("Advanced Settings")
    // Typing searches the card. A paste and other shortcuts do nothing.
    await t.mockInput.typeText("unwanted")
    await t.mockInput.pasteBracketedText("pasted")
    t.mockInput.pressKey("n", { ctrl: true })
    expect(await shows(t, "No results")).toContain("⌕ unwanted")
    t.mockInput.pressEscape()
    const closed = await until(t, f => !f.includes("Theme Colors") && f.includes("keep this draft"), "settings dismissed")
    expect(closed).not.toContain("unwanted")
    expect(closed).not.toContain("pasted")
    await t.mockInput.typeText(" intact")
    await shows(t, "keep this draft intact")
  })

  test("the gear opens themes and advanced settings without leaving the agent workspace", async () => {
    const { t } = await setup(undefined, { home: true, size: wide })
    const gear = locate(await shows(t, "⚙"), "⚙")
    await t.mockInput.typeText("unfinished")
    await t.mockMouse.click(gear.x, gear.y)
    await shows(t, "Theme Colors")
    await t.mockMouse.click(1, 1)
    await until(t, f => !f.includes("Theme Colors") && f.includes("unfinished"), "backdrop click preserves chat")
    await t.mockMouse.click(gear.x, gear.y)
    const theme = locate(await shows(t, "Color Theme"), "Color Theme")
    await t.mockMouse.click(theme.x, theme.y)
    const picker = await shows(t, "Select Color Theme")
    expect(picker).toContain("Light Modern")
    expect(picker).not.toContain("Theme Colors")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Select Color Theme") && f.includes("unfinished"), "theme picker dismissed")
    await t.mockMouse.click(gear.x, gear.y)
    await shows(t, "Theme Colors")
    selectAdvanced(t)
    const settings = locate(await shows(t, "Advanced Settings"), "Advanced Settings")
    await t.mockMouse.click(settings.x, settings.y)
    const advanced = await shows(t, "Search settings")
    expect(advanced).toContain("Tab Size")
    expect(advanced).not.toContain("EXPLORER")
    await t.mockInput.pasteBracketedText("tab size")
    await shows(t, "editor.tabSize")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Advanced Settings") && f.includes("unfinished"), "back in chat")
    await t.mockInput.typeText(" draft")
    await shows(t, "unfinished draft")
  })

  test("agent workspace opens a compact project sidebar and provider detail from the footer", async () => {
    const { t } = await setup(undefined, { home: true, size: wide, git: true, usage: { providers: [
      { name: "Claude", window: "weekly", usedPercent: 89, resetsAt: 4102444800 },
      { name: "Claude", window: "5h", usedPercent: 21 },
      { name: "OpenAI", usedPercent: 8 },
    ] } })
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    const first = await until(t, f => !f.includes("Projects") && f.includes("89%"), "footer without sidebar")
    const footer = locate(first, "89%")
    expect(footer.y).toBe(wide.height - 2)
    expect(locate(first, "main").y).toBe(footer.y)
    expect(first).not.toContain("Weekly")
    expect(first).not.toContain("21%")
    await t.mockInput.typeText("unfinished")
    await t.mockMouse.click(footer.x, footer.y)
    const detail = await shows(t, "89% Used")
    expect(detail).toContain("Weekly")
    expect(detail).toContain("Resets")
    expect(detail).toContain("79% Remaining")
    expect(detail).not.toContain("8% Used")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Remaining") && f.includes("unfinished"), "usage popover closed")
    t.mockInput.pressKey("b", { ctrl: true })
    const panel = await shows(t, "Projects")
    expect(panel).not.toContain("Chats")
    expect(panel).toContain("unfinished")
    expect(locate(panel, "Projects").x).toBeGreaterThan(6)
    t.mockInput.pressEscape()
    const collapsed = await until(t, f => !f.includes("Projects") && f.includes("unfinished"), "icon rail remains")
    expect(collapsed).toContain("●──╯")
    const branch = locate(collapsed, "main")
    await t.mockMouse.click(branch.x, branch.y)
    await shows(t, "Commit")
  })

  test("Claude live quotas and explicit refresh populate the footer independently of chat context", async () => {
    const dir = tempDir("vstui-claude-quota-")
    const cli = join(dir, "claude")
    const log = join(dir, "refresh")
    const reply = (value: unknown) => "echo '" + JSON.stringify(value) + "'"
    const report = { limits: [
      { kind: "session", group: "session", percent: 24, resets_at: "2100-01-01T00:00:00Z" },
      { kind: "weekly_all", group: "weekly", percent: 91, resets_at: "2100-01-02T00:00:00Z" },
      { kind: "weekly_scoped", group: "weekly", percent: 8, scope: { model: { display_name: "Fable" } } },
    ] }
    writeFileSync(cli, [
      "#!/bin/sh", "IFS= read -r line || true", 'case "$line" in *control_request*)',
      'echo "$line" > "' + log + '"',
      reply({ type: "control_response", response: { subtype: "success", request_id: "quota", response: { rate_limits: report } } }),
      "exit 0 ;; esac",
      reply({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: {
        five_hour: { utilization: 0.21, resetsAt: 4102444800 }, seven_day: { utilization: 0.89, resetsAt: 4102531200 },
      } } }),
      reply({ type: "assistant", message: { model: "claude-sonnet", content: [{ type: "text", text: "Offline response" }],
        usage: { input_tokens: 2000, cache_creation_input_tokens: 5500, cache_read_input_tokens: 12000, output_tokens: 500 } } }),
      reply({ type: "result", modelUsage: { "claude-sonnet": { contextWindow: 200000 } }, usage: { input_tokens: 45000, output_tokens: 5500 } }),
    ].join("\n"), { mode: 0o700 })
    const userSettings = JSON.stringify({ "agents.provider": "claude", "agents.claude.path": cli, "agents.codex.path": join(dir, "absent") })
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    const chat = projectChats.get(root)!.active
    await shows(t, "What would you like")
    await t.mockInput.typeText("offline task")
    t.mockInput.pressEnter()
    const frame = await until(t, f => f.includes("Offline response") && !chat.running && f.includes("89%"), "Claude weekly quota")
    expect(chat.contextUsage).toEqual({ used: 20000, limit: 200000, turnOnly: false })
    expect(existsSync(log)).toBeFalse()
    const footer = locate(frame, "89%")
    await t.mockMouse.click(footer.x, footer.y)
    const detail = await shows(t, "89% Used")
    expect(detail).toContain("21% Used")
    expect(detail).toContain("Weekly")
    expect(detail).toContain("5h")
    const refresh = locate(detail, "↻")
    await t.mockMouse.click(refresh.x, refresh.y)
    const updated = locate(await shows(t, "91%"), "91%")
    expect(JSON.parse(readFileSync(log, "utf8"))).toMatchObject({ type: "control_request", request: { subtype: "get_usage" } })
    await t.mockMouse.click(updated.x, updated.y)
    expect(await shows(t, "24% Used")).toContain("Fable")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Remaining"), "close usage")
    await t.mockInput.typeText("/context")
    t.mockInput.pressEnter()
    expect(await shows(t, "20,000 of 200,000 tokens")).toContain("10%")
    expect(chat.entries.filter(entry => entry.kind === "user")).toHaveLength(1)
  })

  test("agent workspace loads local quotas and refreshes from the user-selected CLI", async () => {
    const cli = join(tempDir("vstui-quota-"), "codex")
    writeFileSync(cli, [
      "#!/bin/sh", "read init", 'echo \'{"id":1,"result":{}}\'', "read initialized", "read request",
      'echo \'{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":37}}}}\'',
    ].join("\n"), { mode: 0o755 })
    const noClaude = join(dirname(cli), "claude")
    writeFileSync(noClaude, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.codex.path": cli, "agents.claude.path": noClaude })
    const { t } = await setup(undefined, { home: true, size: wide, userSettings,
      usage: { providers: [{ name: "Claude", used: 56, limit: 100 }, { name: "OpenAI", usedPercent: 0 }] } })
    const frame = await shows(t, "56%")
    expect(frame).toContain("0%")
    expect(frame).not.toContain("37%")
    const refresh = locate(frame, "↻")
    await t.mockMouse.click(refresh.x, refresh.y)
    expect(await shows(t, "37%")).toContain("56%")
  })

  test("Game theme opens ten games on acceptance, keeps drafts and restores chat input on exit", async () => {
    const { t, config } = await setup(undefined, { home: true, size: wide })
    const input = t.mockInput
    await shows(t, "What would you like")
    const preview = async () => {
      await menu(t, "Theme Presets")
      await shows(t, "Folded Dark")
      await input.typeText("Game Dark")
      const frame = await until(t, f => currentTheme().appearance.showGames === true && f.includes("Game Dark"), "Game preview")
      expect(frame).not.toContain("Star Catch")
    }
    await preview()
    input.pressEscape()
    await until(t, f => !currentTheme().appearance.showGames && !f.includes("Game Dark"), "original theme")
    const path = join(config, "themes", "game-dark.json")
    expect(existsSync(path)).toBe(false)

    await preview()
    input.pressEnter()
    expect(await shows(t, "Star Catch")).toContain("Echo Keys")
    expect(JSON.parse(readFileSync(path, "utf8")).appearance.showGames).toBe(true)
    input.pressEscape()
    const button = locate(await shows(t, "Mini Games   F2"), "Mini Games")
    await t.mockMouse.click(button.x, button.y)
    await shows(t, "Star Catch")
    input.pressKey("F2")
    await shows(t, "Mini Games   F2")
    await input.typeText("my draft")
    await shows(t, "my draft")
    // Both events can arrive in one terminal read, before the overlay is drawn.
    input.pressKey("F2")
    input.pressKey("8")
    await shows(t, "U Undo")
    await input.typeText("dd")
    await input.pasteBracketedText("extra")
    input.pressKey("p")
    await shows(t, "Paused")
    input.pressEscape()
    await shows(t, "Star Catch")
    input.pressEscape()
    await shows(t, "my draft")
    await input.typeText("!")
    expect(await shows(t, "my draft!")).not.toContain("extra")
    await menu(t, "Mini Games")
    await shows(t, "Echo Keys")
    input.pressEscape()
    await shows(t, "my draft!")
    await menu(t, "Theme Presets")
    await shows(t, "Folded Dark")
    await input.typeText("Folded Dark")
    input.pressEnter()
    await until(t, f => !f.includes("Folded Dark") && currentTheme().appearance.iconStyle === "folded", "non-game theme")
    input.pressKey("F2")
    await input.typeText("ok")
    expect(await shows(t, "my draft!ok")).not.toContain("Mini Games")
  })

  test("agent workspace previews a folded theme, restores the previous JSON and installs on Enter", async () => {
    const base = { name: "My existing theme", type: "dark", colors: { "vstui.accent": "#efa2a5" } }
    const { t, config } = await setup(undefined, { home: true, size: wide, themes: [base],
      userSettings: JSON.stringify({ "workbench.colorTheme": base.name }) })
    await shows(t, "What would you like")
    expect(currentTheme().workspace.accent).toBe("#efa2a5")
    const go = async () => {
      await menu(t, "Theme Presets")
      await shows(t, "Folded Dark")
      t.mockInput.pressArrow("down")
      await until(t, () => currentTheme().appearance.iconStyle === "folded", "folded preview")
    }
    await go()
    t.mockInput.pressEscape()
    await until(t, () => currentTheme().workspace.accent === "#efa2a5", "restored JSON theme")
    const path = join(config, "themes", "folded-dark.json")
    expect(existsSync(path)).toBe(false)
    await go()
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("Folded Dark") && existsSync(path), "saved folded theme")
    const saved = JSON.parse(readFileSync(path, "utf8"))
    expect(saved.appearance.iconStyle).toBe("folded")
    await until(t, () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.colorTheme"] === saved.name, "active preset")
    expect(JSON.parse(readFileSync(join(config, "themes", "0.json"), "utf8"))).toEqual(base)
    await menu(t, "Theme JSON")
    await shows(t, "folded-dark.json")
    await t.mockInput.typeText("Folded Dark")
    t.mockInput.pressEnter()
    await shows(t, '"name": "Folded Dark"')
  })

  test("agent workspace creates a new editable dark JSON theme from the menu", async () => {
    const { t, config } = await setup(undefined, { home: true, size: wide })
    await shows(t, "What would you like")
    await menu(t, "Theme JSON")
    await shows(t, "+ Dark Modern")
    t.mockInput.pressEnter()
    await shows(t, "my-dark.json")
    const path = join(config, "themes", "my-dark.json")
    expect(JSON.parse(readFileSync(path, "utf8")).appearance.iconStyle).toBe("cat")
    const original = readFileSync(path, "utf8")
    await t.mockInput.typeText(" ")
    t.mockInput.pressKey("s", { ctrl: true })
    await until(t, () => readFileSync(path, "utf8") === " " + original, "saved theme draft")
    await t.mockInput.typeText(" ")
    writeFileSync(path, original)
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "changed on disk")
    expect(readFileSync(path, "utf8")).toBe(original)
  })

  async function askForIcon(t: TestRendererSetup): Promise<void> {
    await menu(t, "Create Icon with Agent")
    await shows(t, "mark")
    t.mockInput.pressEnter()
    await shows(t, "Describe the icon")
    await t.mockInput.typeText("a small star")
    t.mockInput.pressEnter()
  }

  test("agent workspace previews the agent theme and writes it only on Apply", async () => {
    const design = { name: "Arctic Blue", type: "light", colors: { "vstui.accent": "#24599c" },
      appearance: { iconStyle: "penguin", fontScale: 110 } }
    const userSettings = fakeAgent("grep -q 'cool blue tones' || exit 1\necho '" + JSON.stringify(design) + "'")
    const { t, config } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await t.mockInput.typeText("unfinished changes")
    const before = currentTheme()
    const ask = async () => {
      await menu(t, "Create Theme with Agent")
      await shows(t, "Describe the theme")
      await t.mockInput.typeText("cool blue tones")
      t.mockInput.pressEnter()
      await shows(t, "Apply this theme?")
      expect(currentTheme().appearance).toMatchObject(design.appearance)
    }
    await ask()
    const file = join(config, "themes", "arctic-blue.json")
    expect(existsSync(file)).toBe(false)
    t.mockInput.pressEscape()
    await until(t, () => currentTheme() === before, "preview canceled")
    expect(existsSync(file)).toBe(false)
    await ask()
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, () => existsSync(file) && currentTheme().appearance.iconStyle === "penguin", "theme installed")
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject(design)
    expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.colorTheme"]).toBe("Arctic Blue")
    t.mockInput.pressKey("r", { ctrl: true })
    await shows(t, "unfinished changes")
  })

  test("agent workspace rejects invalid agent themes without saving model output", async () => {
    const userSettings = fakeAgent("cat >/dev/null; echo '{\"name\":\"unsafe\",\"type\":\"dark\",\"include\":\"secret\"}'")
    const { t, config } = await setup(undefined, { home: true, size: wide, userSettings })
    await menu(t, "Create Theme with Agent")
    await shows(t, "Describe the theme")
    await t.mockInput.typeText("purple")
    t.mockInput.pressEnter()
    expect(await shows(t, "The agent returned an invalid theme.")).not.toContain("secret")
    expect(existsSync(join(config, "themes"))).toBe(false)
  })

  test("agent workspace applies a generated icon only after preview and keeps the original draft and theme", async () => {
    const rows = Array.from({ length: 16 }, (_, i) => ".".repeat(i) + "#" + ".".repeat(15 - i))
    const base = { name: "Soft", type: "light", colors: { "vstui.accent": "#852831" }, appearance: { iconStyle: "puppy" } }
    const script = "grep -q 'a small star' || exit 1\necho '" + JSON.stringify({ new: rows }) + "'"
    const userSettings = JSON.stringify({ ...JSON.parse(fakeAgent(script)), "workbench.colorTheme": "Soft" })
    const { t, config } = await setup(undefined, { home: true, size: wide, userSettings, themes: [base] })
    await shows(t, "What would you like")
    await t.mockInput.typeText("draft for later")
    await askForIcon(t)
    await shows(t, "Apply this icon?")
    expect(currentTheme().icons.new).toEqual(rows)
    t.mockInput.pressEscape()
    await until(t, () => !currentTheme().icons.new, "canceled icon")
    const path = join(config, "themes", "my-icon.json")
    expect(existsSync(path)).toBe(false)
    await askForIcon(t)
    await shows(t, "Apply this icon?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, () => existsSync(path) && !!currentTheme().icons.new, "applied icon")
    const saved = JSON.parse(readFileSync(path, "utf8"))
    expect(saved).toMatchObject({ ...base, name: "My Icon", icons: { new: rows } })
    expect(JSON.parse(readFileSync(join(config, "themes", "0.json"), "utf8"))).toEqual(base)
    t.mockInput.pressKey("r", { ctrl: true })
    await shows(t, "draft for later")
  })

  test("agent workspace rejects malformed icon output without creating a theme", async () => {
    const userSettings = fakeAgent("cat >/dev/null; echo '<svg onload=bad>'")
    const { t, config } = await setup(undefined, { home: true, size: wide, userSettings })
    await shows(t, "What would you like")
    await askForIcon(t)
    expect(await shows(t, "The agent returned an invalid icon.")).not.toContain("onload")
    expect(existsSync(join(config, "themes"))).toBe(false)
  })

  test("slash compact hands only the summary to a fresh session, copy and clear stay local", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const userSettings = fakeAgent("cat > turn.txt; if grep -q 'Summarize this conversation' turn.txt; then echo concise-handoff; else echo fixture-reply; fi")
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    const chat = sessions.active
    const send = async (value: string) => {
      await t.mockInput.typeText(value)
      await shows(t, value)
      t.mockInput.pressEnter()
    }
    await send("original question")
    await until(t, f => f.includes("fixture-reply") && !chat.running, "first turn")
    await send("/copy")
    await until(t, () => copied.length === 1, "copy last reply")
    expect(copied[0]?.trim()).toBe("fixture-reply")
    const original = chat.sessionId
    await send("/compact")
    await until(t, f => f.includes("concise-handoff") && !chat.running, "summary")
    const request = () => readFileSync(join(root, "turn.txt"), "utf8")
    expect(request()).toContain("original question")
    expect(chat.sessionId).not.toBe(original)
    await send("continue here")
    await until(t, () => !chat.running && request().includes("continue here"), "summary sent once")
    expect(request()).toContain("concise-handoff")
    expect(request()).not.toContain("original question")
    await send("last turn")
    await until(t, () => !chat.running && request().includes("last turn"), "continued")
    expect(request()).not.toContain("concise-handoff")
    chat.options = { model: "preserved" }
    await send("/clear")
    await until(t, () => sessions.active !== chat, "new context")
    expect(sessions.active.options).toEqual(chat.options)
    expect(sessions.active.entries).toHaveLength(0)
    expect(sessions.active.sessionId).not.toBe(chat.sessionId)
    expect(sessions.chats).toContain(chat)
    expect(request()).toContain("last turn")
  })

  test("slash compact preserves the running session when the agent fails", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const userSettings = fakeAgent("cat >/dev/null; echo invalid-summary; exit 1")
    const { t, root } = await setup(undefined, { home: true, size: wide, userSettings, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    const id = chat.sessionId
    chat.entries.push({ kind: "agent", text: "existing-reply" })
    await t.mockInput.typeText("/compact")
    await shows(t, "/compact")
    t.mockInput.pressEnter()
    const frame = await until(t, f => chat.entries.length > 1 && !chat.running && f.includes("existing-reply"), "failed request")
    expect(chat.sessionId).toBe(id)
    expect(frame).not.toContain("invalid-summary")
  })

  test("multiline chat edits preserve explicit breaks, blank lines and indentation through Enter", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, kitty: true, projectChats,
      userSettings: fakeAgent("cat > turn.txt; echo multiline-saved") })
    await shows(t, "sh  ▾")
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await input.typeText("alpha")
    input.pressEnter({ shift: true })
    await input.typeText("한글")
    input.pressKey("j", { ctrl: true })
    input.pressEnter({ meta: true })
    await input.pasteBracketedText("  indented\r\nfinal")
    const draft = await shows(t, "indented")
    expect(draft).not.toContain("↵")
    expect(chat.input.text).toBe("alpha\n한글\n\n  indented\nfinal")
    expect(chat.entries).toHaveLength(0)
    const end = t.renderer.getCursorState()
    input.pressArrow("up")
    await until(t, () => t.renderer.getCursorState().y === end.y - 1, "move to indented line")
    await input.typeText("X")
    await shows(t, "indXented")
    const prompt = "alpha\n한글\n\n  indXented\nfinal"
    expect(chat.input.text).toBe(prompt)
    input.pressEnter()
    await shows(t, "multiline-saved")
    expect(readFileSync(join(root, "turn.txt"), "utf8")).toContain(prompt)
    expect(chat.entries[0]).toMatchObject({ kind: "user", text: prompt })
    expect(chat.input.empty).toBe(true)
  })

  test("Ctrl+D and the chat menu delete one draft line without sending or changing provider shortcuts", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await input.pasteBracketedText("first\n지울 줄\nlast")
    await shows(t, "지울 줄")
    input.pressArrow("up")
    input.pressKey("d", { ctrl: true })
    await until(t, () => chat.input.text === "first\nlast", "middle line deleted")
    expect(chat.input.cursor).toBe(6)
    input.pressKey("u", { ctrl: true })
    await shows(t, "Provider Accounts")
    input.pressEscape()
    await until(t, f => f.includes("last") && !f.includes("Provider Accounts"), "return from providers")
    await menu(t, "Delete Current Line")
    await until(t, () => chat.input.text === "first", "last line deleted")
    expect(chat.input.cursor).toBe(5)
    expect(chat.entries).toHaveLength(0)
  })

  test("Kitty Ctrl+Shift+K deletes one chat line and user mappings take precedence", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const keybindings = JSON.stringify([{ key: "ctrl+d", command: "vstui.provider" }])
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats, kitty: true, keybindings })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    await t.mockInput.pasteBracketedText("keep\nremove")
    await shows(t, "remove")
    t.mockInput.pressKey("d", { ctrl: true })
    await shows(t, "Provider Accounts")
    expect(chat.input.text).toBe("keep\nremove")
    t.mockInput.pressEscape()
    await until(t, f => f.includes("remove") && !f.includes("Provider Accounts"), "dismiss agent picker")
    t.mockInput.pressKey("k", { ctrl: true, shift: true })
    await until(t, () => chat.input.text === "keep", "Kitty line deletion")
    expect(chat.entries).toHaveLength(0)
  })

  test("paste shortcuts insert the current clipboard at the chat cursor without submitting", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const reads: boolean[] = []
    let clipboard = "안녕\r\nWorld"
    const { t, root } = await setup(undefined, { home: true, size: wide, kitty: true, projectChats,
      readClipboard: async images => { reads.push(images); return clipboard },
    })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    await t.mockInput.typeText("ac")
    t.mockInput.pressArrow("left")
    t.mockInput.pressKey("\x1b[118;9u") // Cmd+V
    await until(t, () => chat.input.text === "a안녕\nWorldc", "macOS paste at cursor")
    clipboard = "!"
    t.mockInput.pressKey("v", { ctrl: true })
    t.mockInput.pressKey("v", { ctrl: true, shift: true })
    t.mockInput.pressKey("\x1b[2;2~") // Shift+Insert
    await until(t, () => chat.input.text === "a안녕\nWorld!!!c", "other paste shortcuts")
    chat.input.set("")
    await t.mockInput.typeText("/")
    await shows(t, "/new")
    clipboard = "/plan plan text"
    t.mockInput.pressKey("v", { ctrl: true })
    await until(t, f => chat.input.text === clipboard && !f.includes("/new"), "literal slash command")
    expect(reads).toEqual([true, true, true, true, false])
    expect(chat.entries).toHaveLength(0)
    await t.mockInput.pasteBracketedText("일반 붙여넣기")
    await until(t, () => chat.input.text === clipboard + "일반 붙여넣기", "bracketed paste only once")
    expect(reads).toHaveLength(5)
  })

  test("pasting a PNG attaches it without sending or replacing the draft, and rejects invalid bytes", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAALSURBVAiZY2BABwAAEgABb/pjtwAAAABJRU5ErkJggg=="
    let image = Buffer.from(png, "base64")
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats,
      readClipboard: async images => images ? image : undefined,
    })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    await t.mockInput.typeText("unsent draft")
    t.mockInput.pressKey("v", { ctrl: true })
    await shows(t, "clipboard.png")
    expect(await chat.images.payload()).toEqual([png])
    image = Buffer.from("invalid")
    t.mockInput.pressKey("v", { ctrl: true })
    await shows(t, "Choose a PNG")
    expect(chat.images.names).toEqual(["clipboard.png"])
    expect(chat.input.text).toBe("unsent draft")
    expect(chat.entries).toHaveLength(0)
  })

  test("chat paste can reuse a drag copy when host clipboard access is unavailable", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    chat.entries.push({ kind: "agent", text: "copy this answer" })
    t.renderer.requestRender()
    const p = locate(await shows(t, "copy this answer"), "copy this answer")
    await t.mockMouse.drag(p.x, p.y, p.x + 8, p.y)
    t.mockInput.pressKey("v", { ctrl: true })
    await until(t, () => chat.input.text === "copy this", "paste dragged text")
    expect(copied).toEqual(["copy this"])
  })

  test("multiline chat closes slash completion without invoking a command and survives a small split", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, kitty: true, projectChats })
    await shows(t, "Claude Code  ▾")
    const chat = projectChats.get(root)!.active
    const input = t.mockInput
    await input.typeText("/ren")
    await shows(t, "/rename")
    input.pressEnter({ shift: true })
    await input.typeText("literal")
    const draft = await shows(t, "literal")
    expect(draft).not.toContain("/rename")
    expect(chat.input.text).toBe("/ren\nliteral")
    input.pressKey("\\", { ctrl: true })
    await until(t, () => t.renderer.getCursorState().x > wide.width / 2, "second split")
    await input.pasteBracketedText("right1\nright2\nright3\nright4\nright5")
    await shows(t, "right5")
    t.resize(100, 13)
    const compact = await until(t, f => t.renderer.width === 100 && f.includes("right5"), "small pane")
    expect(compact).toContain("literal")
    expect(chat.input.text).toBe("/ren\nliteral")
    const cursor = t.renderer.getCursorState()
    expect(cursor.visible).toBe(true)
    expect(cursor.x).toBeGreaterThan(50)
    expect(cursor.y).toBeLessThan(13)
  })

  test("a wrapped Korean chat link accepts both cells of its last character, but a drag never follows it", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const opened: string[] = []
    const { t, root } = await setup(undefined, { home: true, size: { width: 84, height: 29 }, projectChats, openExternal: url => !!opened.push(url) })
    await shows(t, "What would you like")
    const url = "https://example.org/guide?mode=compact&lang=ko#intro"
    const label = "시작 " + "긴 제목의 링크 ".repeat(7) + "도착"
    projectChats.get(root)!.active.entries.push({ kind: "agent", text: "참고 [" + label + "](" + url + ")" })
    t.renderer.requestRender()
    const frame = await shows(t, "도착")
    const { x, y } = locate(frame, "도착")
    expect(y).toBeGreaterThan(locate(frame, "시작").y)
    const left = width(frame.split("\n")[y]!.slice(0, x))
    await t.mockMouse.pressDown(left, y)
    await t.mockMouse.moveTo(left + 2, y)
    await t.mockMouse.moveTo(left, y)
    await t.mockMouse.release(left, y)
    await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("external website")
    await t.mockMouse.pressDown(left, y)
    await t.mockMouse.release(left + 1, y)
    await shows(t, "Do you want vstui to open the external website?")
    expect(opened).toEqual([])
    t.mockInput.pressEnter()
    await until(t, () => opened.length > 0, "approved web link")
    expect(opened).toEqual([url])
  })

  test("Kitty chat graphics route a Korean link click and reject a changed target during streaming", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const opened: string[] = []
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats, openExternal: url => !!opened.push(url) })
    await shows(t, "What would you like")
    const label = "한국어로표시한웹사이트"
    const reply = { kind: "agent" as const, text: "클릭 [" + label + "](https://example.org/before)" }
    projectChats.get(root)!.active.entries.push(reply)
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    t.renderer.requestRender()
    const graphic = () => findChatImage(t.renderer.root, width(label) * 18, 36)
    await until(t, () => !!graphic(), "Korean link graphic")
    await t.renderOnce()
    const { x, y } = graphic()!
    await t.mockMouse.pressDown(x + 2, y)
    reply.text = reply.text.replace("before", "after")
    t.renderer.requestRender()
    await t.renderOnce()
    await t.mockMouse.release(x + 2, y)
    await t.renderOnce()
    await t.mockMouse.click(x + 3, y)
    await t.renderOnce()
    expect(opened).toEqual([])
    t.mockInput.pressEnter()
    await until(t, () => opened.length > 0, "confirmed updated link")
    expect(opened).toEqual(["https://example.org/after"])
  })

  test("chat raw and inline URLs open through the prompt, and a wrapped file opens at its first linked line", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const path = "src/" + "subdirectory/".repeat(6) + "detail.ts"
    const files = { [path]: Array.from({ length: 100 }, (_, i) => "sampleline" + (i + 1)).join("\n") }
    const { t, root, copied } = await setup(undefined, { home: true, size: { width: 85, height: 34 }, projectChats, files })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    const web = "https://example.org/raw?source=chat"
    const inline = "http://localhost:7234/" + "path/".repeat(13) + "endPoint"
    chat.entries.push({ kind: "user", text: web, context: null },
      { kind: "agent", text: "See `" + inline + "` and `" + path + "#L53-L56`" })
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    t.renderer.requestRender()
    for (const [index, label] of ["raw?source", "endPoint"].entries()) {
      const point = locate(await shows(t, label), label)
      await t.mockMouse.click(point.x + 1, point.y)
      await t.renderOnce() // Kitty draws the confirmation as an image.
      t.mockInput.pressArrow("down")
      t.mockInput.pressEnter()
      await until(t, () => copied.length > index, "copy original URL")
    }
    expect(copied).toEqual([web, inline])
    const point = locate(await shows(t, "detail.ts"), "detail.ts")
    await t.mockMouse.click(point.x + 3, point.y)
    const file = await shows(t, "sampleline53")
    expect(file).not.toContain("sampleline52")
  })

  test("a chat web link requires confirmation and can be copied without opening the browser", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const opened: string[] = []
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, projectChats, openExternal: url => !!opened.push(url) })
    await shows(t, "What would you like")
    projectChats.get(root)!.active.entries.push({ kind: "agent", text: "[weather](https://example.org/weather)" })
    t.renderer.requestRender()
    const pos = locate(await shows(t, "weather"), "weather")
    await t.mockMouse.click(pos.x + 1, pos.y)
    await shows(t, "https://example.org/weather")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, () => copied.length > 0, "copied URL")
    expect(copied).toEqual(["https://example.org/weather"])
    expect(opened).toEqual([])
  })

  function findChatImage(node: Renderable, width: number, height: number): ImageRenderable | undefined {
    if (node instanceof ImageRenderable && node.source instanceof NativeImage && node.source.width === width && node.source.height === height) return node
    for (const child of node.getChildren()) {
      const image = findChatImage(child as Renderable, width, height)
      if (image) return image
    }
  }

  test("a browser capture travels from the CLI into a clickable image with a readable status", async () => {
    const cli = join(tempDir("vstui-capture-"), "codex")
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAALSURBVAiZY2BABwAAEgABb/pjtwAAAABJRU5ErkJggg=="
    const events = [
      { type: "item.completed", item: { type: "mcp_tool_call", status: "completed", result: { content: [{ type: "image", mimeType: "image/png", data: png }] } } },
      { type: "item.completed", item: { type: "agent_message", text: '::browser-complete{title="Checked weather"}\n\nScreenshot above' } },
    ]
    writeFileSync(cli, "#!/bin/sh\ncat >/dev/null\n" + events.map(e => "printf '%s\\n' '" + JSON.stringify(e) + "'").join("\n") + "\n", { mode: 0o755 })
    const userSettings = JSON.stringify({ "agents.provider": "codex", "agents.codex.path": cli })
    const images: Uint8Array[] = []
    const { t, copied } = await setup(undefined, { home: true, size: wide, userSettings, writeImage: async bytes => {
      if (images.length) throw new Error("Clipboard busy")
      images.push(bytes)
    } })
    await shows(t, "What would you like")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await t.mockInput.typeText("take screenshot")
    t.mockInput.pressEnter()
    expect(await shows(t, "Checked weather")).not.toContain("::browser")
    await until(t, () => !!findChatImage(t.renderer.root, 2, 2), "capture")
    await t.renderOnce()
    const icon = findChatImage(t.renderer.root, 2, 2)!
    await t.mockMouse.click(icon.x, icon.y)
    await shows(t, "2 × 2")
    t.mockInput.pressKey("c", { ctrl: true })
    await shows(t, "Image copied")
    expect(images).toEqual([Buffer.from(png, "base64")])
    t.mockInput.pressKey("c", { ctrl: true })
    expect(await shows(t, "Clipboard busy")).not.toContain("Image copied")
    expect(copied).toEqual([])
  })

  test("a chat Mermaid diagram opens at full size and returns to its original reply", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const { mermaidPicture } = await import("../src/mermaid")
    const code = "graph LR\n A --> B\n"
    const picture = await mermaidPicture(code)
    const { width, height } = imageInfo(picture!.bytes)
    const message = { kind: "agent" as const, text: "Diagram below\n\n```mermaid\n" + code + "```" }
    projectChats.get(root)!.active.entries.push(message)
    t.renderer.requestRender()
    await shows(t, "│A├──►│B│")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    t.renderer.requestRender()
    await until(t, f => !f.includes("│A├──►│B│") && !!findChatImage(t.renderer.root, width, height), "chat diagram")
    await t.renderOnce()
    const icon = findChatImage(t.renderer.root, width, height)!
    await t.mockMouse.click(icon.x + 1, icon.y + 1)
    await shows(t, width + " × " + height)
    t.mockInput.pressEscape()
    await shows(t, "Diagram below")
    expect(message.text).toContain("A --> B")
  })

  test("the hover button copies the displayed SVG as transparent PNG without reloading a changed file", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const images: Uint8Array[] = []
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, projectChats, writeImage: png => { images.push(png) } })
    await shows(t, "What would you like")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const path = join(root, "example.svg")
    writeFileSync(path, '<svg width="139" height="72"><rect width="50" height="72" fill="red"/></svg>')
    const chat = projectChats.get(root)!.active
    chat.input.set("my unfinished draft")
    chat.entries.push({ kind: "agent", text: "![diagram](example.svg)" })
    t.renderer.requestRender()
    await until(t, () => !!findChatImage(t.renderer.root, 139, 72), "chat thumbnail")
    await t.renderOnce()
    const icon = findChatImage(t.renderer.root, 139, 72)!
    const x = icon.x + icon.width + 1
    const y = icon.y
    await t.mockMouse.moveTo(icon.x + 1, y)
    await t.renderOnce()
    await t.mockMouse.moveTo(x, y)
    await shows(t, "Copy Image")
    unlinkSync(path)
    await t.mockMouse.click(x, y)
    await shows(t, "Image copied")
    expect(images).toHaveLength(1)
    expect(imageInfo(images[0]!)).toMatchObject({ format: "png", width: 139, height: 72 })
    const image = NativeImage.decode(images[0]!)
    try {
      const { data } = image.raw("rgba8")
      expect([...data.slice(0, 4)]).toEqual([255, 0, 0, 255])
      expect(data.at(-1)).toBe(0)
    } finally {
      image.dispose()
    }
    expect(copied).toEqual([])
    expect(chat.input.text).toBe("my unfinished draft")
    expect(chat.entries).toHaveLength(1)
  })

  test("a chat SVG thumbnail opens the project image and source and survives a trip back to chat", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    writeFileSync(join(root, "badge.svg"), '<svg width="137" height="71"><rect width="137" height="71" fill="red"/></svg>')
    projectChats.get(root)!.active.entries.push({ kind: "agent", text: "![status-badge](badge.svg)" })
    t.renderer.requestRender()
    await until(t, f => f.includes("status-badge") && !!findChatImage(t.renderer.root, 137, 71), "chat image")
    await t.renderOnce()
    const icon = findChatImage(t.renderer.root, 137, 71)!
    await t.mockMouse.click(icon.x + 1, icon.y + 1)
    await shows(t, "137 × 71")
    t.mockInput.pressKey("p", { ctrl: true })
    await shows(t, '<svg width="137"')
    t.mockInput.pressEscape()
    await shows(t, "status-badge")
  })

  test("dragging a project link copies its selected text on release and clicking still opens it", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    writeFileSync(join(root, "guide.md"), "# unique-reader")
    projectChats.get(root)!.active.entries.push({ kind: "agent", text: "[open-guide](guide.md)" })
    t.renderer.requestRender()
    const pos = locate(await shows(t, "open-guide"), "open-guide")
    await t.mockMouse.pressDown(pos.x, pos.y)
    await t.mockMouse.moveTo(pos.x + 2, pos.y)
    await t.renderOnce()
    expect(copied).toEqual([])
    await t.mockMouse.release(pos.x + 3, pos.y)
    await until(t, () => copied.length > 0, "link text copied on release")
    expect(copied).toEqual(["open"])
    await t.mockMouse.click(pos.x + 1, pos.y)
    await shows(t, "unique-reader")
    expect(copied).toEqual(["open"])
    t.mockInput.pressEscape()
    await shows(t, "open-guide")
  })

  test("dragging in an inactive chat copies multiline text once and ignores clicks and empty drags", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root, copied } = await setup(undefined, { home: true, size: wide, projectChats })
    await shows(t, "What would you like")
    const chat = projectChats.get(root)!.active
    chat.entries.push({ kind: "agent", text: "첫 줄\n둘째 줄" })
    await menu(t, "Split Chat")
    await until(t, () => projectChats.get(root)!.active !== chat, "second chat")
    const other = projectChats.get(root)!.active
    await t.mockInput.typeText("other draft")
    const frame = await shows(t, "other draft")
    const first = locate(frame, "첫 줄")
    const last = locate(frame, "둘째 줄")
    await t.mockMouse.drag(first.x + 1, first.y, last.x + width("둘째 줄") - 1, last.y)
    await until(t, () => copied.length > 0, "multiline selection copied")
    expect(copied).toEqual(["첫 줄\n둘째 줄"])
    expect(chat.selection.active).toBe(true)
    await t.mockMouse.click(first.x, first.y)
    await t.mockMouse.drag(first.x, first.y, first.x, first.y)
    await t.mockMouse.drag(first.x + 10, first.y, first.x + 15, first.y)
    await t.mockInput.pasteBracketedText(copied[0]!.replace("\n", "\r\n"))
    await until(t, () => chat.input.text === "첫 줄\n둘째 줄", "multiline chat paste")
    expect(copied).toEqual(["첫 줄\n둘째 줄"])
    expect(chat.entries).toHaveLength(1)
    expect(other.input.text).toBe("other draft")
  })

  test("message actions show only on hover and copy or append Markdown without sending or losing a draft", async () => {
    const reply = "## Status\n\nWorking **well** today"
    const { t, copied } = await setup(undefined, { home: true, size: wide, userSettings: fakeAgent("cat >/dev/null; printf '%s' '" + reply + "'") })
    await shows(t, "sh  ▾")
    await t.mockInput.typeText("question")
    t.mockInput.pressEnter()
    const frame = await shows(t, "Working well today")
    expect(frame).not.toContain("## Status")
    await t.mockInput.typeText("existing draft")
    const resting = await shows(t, "existing draft")
    expect(resting).not.toContain("⧉")
    const tools = async (over: string, first: string) => {
      const rows = (await shows(t, over)).split("\n")
      const line = rows.findLastIndex(row => row.lastIndexOf(over) >= 34)
      await t.mockMouse.moveTo(width(rows[line]!.slice(0, rows[line]!.lastIndexOf(over))), line)
      const screen = await until(t, f => f.split("\n").some(row => row.includes(first) && row.includes("⧉")), "hover tools")
      const { y } = locate(screen, "⧉")
      const row = screen.split("\n")[y]!
      expect(screen.split("⧉")).toHaveLength(2)
      expect(screen).not.toContain("❞")
      expect(row).toContain("⧉  +")
      return { y, x: width(row.slice(0, row.indexOf("⧉"))) }
    }
    await tools("question", "question")
    const copy = await tools("well today", "Status")
    await t.mockMouse.click(copy.x, copy.y)
    await until(t, () => copied.length === 1, "copy action")
    expect(copied[0]?.trimEnd()).toBe(reply)
    const word = locate(await shows(t, "Working well today"), "well today")
    await t.mockMouse.drag(word.x + 3, word.y, word.x, word.y)
    await until(t, () => copied.length >= 2, "copy on backwards drag")
    expect(copied.slice(1)).toEqual(["well"])
    t.mockInput.pressKey("c", { ctrl: true })
    await until(t, () => copied.length >= 3, "copy selected text again")
    expect(copied.slice(1)).toEqual(["well", "well"])
    const addSelection = await tools("well today", "Status")
    await t.mockMouse.click(addSelection.x + 3, addSelection.y)
    const appended = await until(t, f => f.split("\n")[locate(f, "existing draft").y + 1]?.includes("well") ?? false, "append selection")
    expect(appended).not.toContain("Working…")
    await t.mockMouse.moveTo(word.x, word.y)
    await t.mockMouse.click(word.x, word.y)
    const add = await tools("Status", "Status")
    await t.mockMouse.click(add.x + 3, add.y)
    const draft = await shows(t, "Working **well** today")
    const lines = draft.split("\n")
    const start = locate(draft, "## Status")
    expect(lines.slice(start.y, start.y + 3).map(line => line.slice(start.x, start.x + 24).trimEnd())).toEqual([
      "## Status", "", "Working **well** today",
    ])
    const last = locate(draft, "Working **well** today")
    await t.mockMouse.moveTo(last.x, last.y)
    await until(t, f => !f.includes("⧉"), "transcript actions hidden")
    expect(draft).not.toContain("Working…")
  })

  test("agent workspace starts in the composer and keeps drafts and replies with their chat", async () => {
    const { t } = await setup(undefined, { home: true, size: { width: 128, height: 26 }, userSettings: fakeAgent("sleep 0.3; echo answer; cat") })
    const frame = await shows(t, "What would you like")
    expect(frame).toContain("sh  ▾")
    expect(frame).toContain("●──╯")
    expect(frame).not.toContain("Ctrl+")
    expect(frame).not.toContain("EXPLORER")
    await t.mockInput.typeText("first question")
    t.mockInput.pressEnter()
    await shows(t, "Working…")
    t.mockInput.pressKey("n", { ctrl: true })
    await shows(t, "What would you like")
    await t.mockInput.typeText("second draft")
    t.mockInput.pressKey("r", { ctrl: true })
    await shows(t, "first question")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    const reply = await shows(t, "answer")
    expect(reply).not.toContain("second draft")
    t.mockInput.pressKey("r", { ctrl: true })
    t.mockInput.pressArrow("up")
    t.mockInput.pressEnter()
    await shows(t, "second draft")
  })

  test("agent workspace navigates to an agent and the Git review with Tab and Enter", async () => {
    const { t, root } = await setup(undefined, { home: true, size: { width: 80, height: 22 }, git: true })
    writeFileSync(join(root, "notes.txt"), "edited locally\\n")
    await shows(t, "Claude Code  ▾")
    t.mockInput.pressTab()
    await shows(t, "Ctrl+U")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Codex")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Codex  ▾")
    await t.mockInput.typeText("draft")
    t.mockInput.pressTab()
    await shows(t, "Ctrl+U")
    t.mockInput.pressEnter()
    await shows(t, "notes.txt")
    t.mockInput.pressEnter()
    const review = await shows(t, "edited locally")
    expect(review).toContain("hello")
    expect(review).not.toContain("EXPLORER")
    t.mockInput.pressEscape()
    await shows(t, "notes.txt")
    await shows(t, "Commit")
    t.mockInput.pressKey(" ")
    await shows(t, "Staged Changes")
    expect(gitIn(root, "diff", "--cached", "--name-only").trim()).toBe("notes.txt")
    t.mockInput.pressEscape()
    await shows(t, "draft")
    t.resize(132, 28)
    await until(t, f => f.includes("draft") && !f.includes("Staged Changes"), "distraction-free chat")
    t.mockInput.pressKey("g", { ctrl: true })
    await until(t, f => f.includes("draft") && f.includes("Staged Changes"), "the split workspace")
    t.resize(74, 19)
    await until(t, f => !f.includes("draft") && f.includes("Staged Changes"), "only Git")
    t.mockInput.pressKey("l", { ctrl: true })
    await until(t, f => f.includes("draft") && !f.includes("Staged Changes"), "only the conversation")
  })

  test("agent workspace lets a mouse open Git and return to chat without losing a draft", async () => {
    const { t } = await setup(undefined, { home: true, size: tall })
    const frame = await shows(t, "Claude Code  ▾")
    const git = locate(frame, "●──╯")
    await t.mockInput.typeText("pending chat")
    await t.mockMouse.click(git.x, git.y)
    const changes = await shows(t, "No git repository.")
    const chat = locate(changes, "╰┐─╯")
    await t.mockMouse.click(chat.x, chat.y)
    await shows(t, "pending chat")
  })

  test("agent workspace keeps compact sidebar images clickable and falls back to glyphs in short terminals", async () => {
    const { t } = await setup(undefined, { home: true, size: tall })
    await shows(t, "Claude Code  ▾")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await until(t, f => !f.includes("●──╯"), "graphical toolbar")
    await t.renderOnce()
    const toolbar: ImageRenderable[] = []
    const walk = (node: Renderable) => {
      if (!node.visible) return
      if (node instanceof ImageRenderable && node.source && node.x < 8) toolbar.push(node)
      for (const child of node.getChildren()) walk(child as Renderable)
    }
    walk(t.renderer.root)
    expect(toolbar).toHaveLength(7)
    expect(toolbar.every(icon => icon.width === 4 && icon.height === 2)).toBe(true)
    t.mockInput.pressTab()
    await until(t, () => {
      const graphic = (node: Renderable): boolean => node instanceof ImageRenderable
        ? node.width === tall.width - 8 - 4 && node.height > 4 && !!node.source
        : node.getChildren().some(child => graphic(child as Renderable))
      return graphic(t.renderer.root)
    }, "graphical menu alongside sidebar")
    expect(toolbar.every(icon => !!icon.source)).toBe(true)
    t.mockInput.pressEscape()
    await until(t, () => toolbar.every(icon => !!icon.source), "sidebar after dismissing the menu")
    const host = toolbar[4]!
    await t.mockMouse.click(host.x + 1, host.y)
    await until(t, () => toolbar.every(icon => !!icon.source), "sidebar while choosing the host")
    setRendererCapabilities(t.renderer, { kitty_graphics: false })
    await shows(t, "Remote-SSH")
    await shows(t, "Local Machine")
    t.mockInput.pressEscape()
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await until(t, () => toolbar.every(icon => !!icon.source), "sidebar after dismissing the host picker")
    const git = toolbar[3]!
    await t.mockMouse.moveTo(git.x + 2, git.y + 1)
    await shows(t, "Git")
    await t.mockMouse.click(git.x + git.width, git.y + git.height)
    await shows(t, "No git repository.")
    t.resize(60, 13)
    await shows(t, iconSet(undefined).glyph.scm)
    expect(toolbar.every(icon => !icon.source)).toBe(true)
    t.mockInput.pressEscape()
    await shows(t, "Claude Code  ▾")
    t.resize(90, 24)
    await until(t, () => toolbar.every(icon => !!icon.source), "sidebar images restored")
  })

  test("agent workspace sends and stops a turn from the same large target", async () => {
    const { t } = await setup(undefined, { home: true, size: tall, userSettings: fakeAgent("echo started; sleep 30") })
    await shows(t, "What would you like")
    await t.mockInput.typeText("run")
    const button = locate(await shows(t, "▄▀██▀▄"), "▄▀██▀▄")
    await t.mockMouse.click(button.x, button.y)
    await shows(t, "started")
    const stop = locate(t.captureCharFrame(), "████")
    await t.mockMouse.click(stop.x, stop.y)
    await shows(t, "Stopped.")
    await shows(t, "▄▀██▀▄")
  })

  test("Ctrl+Space and the input source menu preserve a draft and do not send a turn", async () => {
    let switches = 0
    const { t } = await setup(undefined, { home: true, kitty: true, size: wide,
      switchInputSource: async () => ++switches === 1 ? "ko" : "missing" })
    await t.mockInput.typeText("draft ")
    await shows(t, "draft")
    t.mockInput.pressKey(" ", { ctrl: true })
    await shows(t, "한글")
    expect(switches).toBe(1)
    await t.mockInput.typeText("한글fff")
    await shows(t, "draft 한글fff")
    await menu(t, "Switch Korean")
    expect(await shows(t, "Add Korean and English")).toContain("draft 한글fff")
    expect(switches).toBe(2)
  })

  test("a clipped Korean draft keeps the native cursor on screen and yields it to the menu search", async () => {
    const { t } = await setup(undefined, { home: true, size: { width: 72, height: 19 } })
    await shows(t, "Claude Code")
    await t.mockInput.pasteBracketedText("긴입력".repeat(50) + "end")
    const frame = await shows(t, "end")
    const { x, y } = locate(frame, "end")
    const end = width(frame.split("\n")[y]!.slice(0, x + 3))
    const cursor = () => t.renderer.getCursorState()
    expect(cursor()).toMatchObject({ x: end + 1, y: y + 1, visible: true })
    expect(end).toBeLessThan(72)
    t.mockInput.pressTab()
    await shows(t, "Ctrl+U")
    await t.mockInput.typeText("settings")
    const query = locate(await shows(t, "settings"), "settings")
    expect(cursor()).toMatchObject({ y: query.y + 1, visible: true })
    expect(query.y).not.toBe(y)
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("settings") && f.includes("end"), "return to clipped draft")
    expect(cursor()).toMatchObject({ x: end + 1, y: y + 1, visible: true })
  })

  test("Dock leaves the active chat cursor on the correct input cell across splits and popups", async () => {
    const theme = themePresets("light").find(preset => preset.name === "Liquid Glass Light")!
    const { t } = await setup(undefined, { home: true, kitty: true, size: wide, themes: [theme],
      userSettings: JSON.stringify({ "workbench.colorTheme": theme.name }) })
    const cursor = () => {
      const { x, y, visible } = t.renderer.getCursorState()
      return { x, y, visible }
    }
    const cell = async (label: string) => {
      const graphic = () => findChatImage(t.renderer.root, width(label) * 18, 36)
      await until(t, () => !!graphic(), "rendered draft")
      await t.renderOnce()
      const { x, y } = graphic()!
      return { x, y }
    }
    const input = t.mockInput
    await shows(t, "Claude Code  ▾")
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, f => !f.includes("Projects"), "hide project sidebar")
    const empty = cursor()
    expect(empty.visible).toBe(true)
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    await t.renderOnce()
    await t.renderOnce()
    expect(cursor()).toEqual(empty)
    const prompt = "ㄹㄹㄹfff"
    await input.pasteBracketedText(prompt)
    const start = await cell(prompt)
    expect(empty).toEqual({ x: start.x + 1, y: start.y + 1, visible: true })
    expect(cursor()).toEqual({ ...empty, x: empty.x + width(prompt) })
    for (let i = 0; i < 4; i++) input.pressArrow("left")
    await until(t, () => cursor().x === empty.x + width("ㄹㄹ"), "cursor between wide characters")
    await shows(t, "ㄹ")
    expect(cursor().visible).toBe(true)
    input.pressKey(",", { ctrl: true })
    await until(t, () => !cursor().visible, "settings take focus")
    input.pressEscape()
    await until(t, () => cursor().visible && cursor().x === empty.x + 4, "input regains focus")
    input.pressKey("\\", { ctrl: true })
    await until(t, () => cursor().visible && cursor().x > wide.width / 2, "second pane cursor")
    await input.pasteBracketedText("새 창")
    const second = await cell("새 창")
    expect(cursor()).toEqual({ x: second.x + width("새 창") + 1, y: second.y + 1, visible: true })
    const first = await cell(prompt)
    await t.mockMouse.click(first.x, first.y)
    await until(t, () => cursor().x === first.x + 5, "first pane cursor")
    expect(cursor().visible).toBe(true)
    input.pressKey("b", { ctrl: true })
    await until(t, () => !cursor().visible, "project sidebar takes focus")
    input.pressEscape()
    await until(t, () => cursor().visible && cursor().x === first.x + 5, "chat cursor restored")
  })

  test("automatic updates default to on, keep the opt-out on restart and still allow a manual update", async () => {
    const automatic: boolean[] = []
    let manual = 0
    const updates = { setAutomatic: (enabled: boolean) => automatic.push(enabled), runNow: () => manual++ }
    const e = await setup(undefined, { home: true, size: { width: 138, height: 40 }, updates })
    const { t, root, config } = e
    const click = async (label: string) => {
      const at = locate(await shows(t, label), label)
      await t.mockMouse.click(at.x, at.y)
    }
    const status = (value: string) => until(t, frame => frame.split("\n").some(row =>
      row.includes("Automatic Updates") && row.includes(value)), "automatic updates " + value)
    const saved = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["update.auto"]
    await click("⚙")
    await click("General")
    await status("Enabled")
    expect(automatic).toEqual([true])
    await click("Automatic Updates")
    await status("Disabled")
    expect(saved()).toBe(false)
    expect(automatic).toEqual([true, false])

    e.wb.destroy()
    await e.wb.dispose()
    e.wb = new Workbench(t.renderer, e.server.client, root, { onQuit: () => {}, extensions: false, updates })
    await e.wb.start()
    await click("⚙")
    await click("General")
    await status("Disabled")
    await click("Update Now")
    await until(t, frame => manual === 1 && !frame.includes("Update Now"), "manual update while disabled")
    expect(saved()).toBe(false)
    expect(automatic).toEqual([true, false, false])
    await click("⚙")
    await click("General")
    await click("Automatic Updates")
    await status("Enabled")
    expect(saved()).toBe(true)
    expect(automatic).toEqual([true, false, false, true])
  })

  test("remote settings cannot start updates or control the local executable", async () => {
    const automatic: boolean[] = []
    const updates = { setAutomatic: (enabled: boolean) => automatic.push(enabled), runNow: () => {} }
    const { t } = await setup(undefined, { home: true, size: wide, updates, remote: { host: "box", path: "" } })
    const gear = locate(await shows(t, "⚙"), "⚙")
    await t.mockMouse.click(gear.x, gear.y)
    const general = locate(await shows(t, "General"), "General")
    await t.mockMouse.click(general.x, general.y)
    const frame = await shows(t, "Advanced Settings")
    expect(frame).not.toContain("Automatic Updates")
    expect(frame).not.toContain("Update Now")
    const advanced = locate(frame, "Advanced Settings")
    await t.mockMouse.click(advanced.x, advanced.y)
    await shows(t, "Search settings")
    await t.mockInput.typeText("update.auto")
    expect(await shows(t, "update.auto")).not.toContain("Automatic Updates")
    expect(automatic).toEqual([])
  })

  test("grouping settings switch the live sidebar and preserve existing appearance overrides", async () => {
    const previous = { iconSize: 2, fontScale: 110 }
    const { t, config } = await setup(undefined, { home: true, size: wide,
      userSettings: JSON.stringify({ "workbench.chatAppearance": previous }) })
    const settings = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.chatAppearance"]
    const click = async (label: string) => {
      const target = locate(await shows(t, label), label)
      await t.mockMouse.click(target.x, target.y)
    }
    await shows(t, "Claude Code")
    await shows(t, "Projects")
    for (const enabled of [false, true]) {
      await click("⚙")
      await click("Workspace")
      await click("Group Chats by Project")
      await until(t, f => f.split("\n").some(line => line.includes("Group Chats by Project") &&
        line.includes(enabled ? "Enabled" : "Disabled")), "updated grouping preference")
      expect(settings()).toEqual({ ...previous, groupChatsByProject: enabled })
      t.mockInput.pressEscape()
      await until(t, f => f.includes("Projects") && !f.includes("Group Chats by Project") &&
        f.split("\n").some(line => line.slice(0, 40).includes("Chats")) !== enabled, "live sidebar")
    }
  })

  test("Dock settings change the live toolbar and keep explicit sidebar and theme overrides", async () => {
    const previous = { toolbar: "bottom", fontScale: 110, iconSize: 2, iconGap: 2, iconStyles: { git: "solid" } }
    const { t, config } = await setup(undefined, { home: true, size: wide,
      userSettings: JSON.stringify({ "workbench.chatAppearance": previous }) })
    const settings = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.chatAppearance"]
    async function click(label: string) {
      const target = locate(await shows(t, label), label)
      await t.mockMouse.click(target.x, target.y)
    }
    await click("⚙")
    await click("Dock")
    await click("Enable Dock")
    await shows(t, "Disable Dock")
    expect(settings()).toEqual({ ...previous, toolbar: "dock", sidebarPosition: "bottom" })
    for (const [label, selected] of [["Icon Size", "3"], ["Icon Spacing", "0"], ["Alignment", "Right"]] as const) {
      await click(label)
      await shows(t, "Default")
      await t.mockInput.typeText(selected)
      t.mockInput.pressEnter()
      await shows(t, "Disable Dock")
    }
    expect(settings()).toEqual({ ...previous, toolbar: "dock", sidebarPosition: "bottom", dockSize: 3, dockGap: 0, dockAlign: "right" })
    await click("Alignment")
    await click("Default")
    await click("Disable Dock")
    await shows(t, "Enable Dock")
    expect(settings()).toEqual({ ...previous, dockSize: 3, dockGap: 0 })
    t.mockInput.pressEscape()
    const frame = await until(t, f => !f.includes("Enable Dock") && f.includes("⚙"), "original sidebar")
    expect(locate(frame, "⚙").x).toBeLessThan(8)
  })

  test("Dock aligns with the chat and the footer while the project sidebar reaches the bottom", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { home: true, size: wide, projectChats,
      userSettings: JSON.stringify({ "workbench.chatAppearance": { toolbar: "dock", iconStyle: "line", dockSize: 3, composerMargin: 2 } }) })
    await shows(t, "Claude Code  ▾")
    projectChats.get(root)!.active.entries.push({ kind: "agent", text: "previous message" })
    await t.mockInput.typeText("draft")
    await shows(t, "previous message")
    await shows(t, "Projects")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const find = (name: string, node: Renderable = t.renderer.root): Renderable | undefined => {
      if (!node.visible) return
      if (node.constructor.name === name) return node
      for (const child of node.getChildren()) {
        const found = find(name, child as Renderable)
        if (found) return found
      }
    }
    const dock = () => find("WorkspaceNav")?.getChildren().find((child): child is ImageRenderable => child instanceof ImageRenderable && !!child.source)
    await until(t, () => (dock()?.width ?? 0) > 10, "rendered Dock")
    const sidebar = find("DetailSidebar")!
    const footer = find("UsageBar")!
    const chat = find("ChatWorkspace")!
    expect(sidebar.y + sidebar.height).toBe(wide.height)
    expect(sidebar.width).toBe(34)
    expect(find("PanelView")).toBeUndefined()
    expect(chat.y + chat.height).toBe(footer.y)
    expect(footer.height).toBe(1)
    expect(dock()!.y).toBe(footer.y + footer.height)
    const middle = (view: Renderable) => view.x + view.width / 2
    expect(middle(dock()!)).toBe(middle(footer))
    expect(middle(dock()!)).toBe(middle(chat))
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, () => !sidebar.visible && !!dock() && middle(dock()!) === wide.width / 2, "Dock re-centered")
    const frame = await shows(t, "draft")
    const input = locate(frame, "draft")
    expect(input.y + 4).toBe(footer.y)
    const usage = locate(frame, "Usage")
    expect(usage.y).toBe(footer.y)
    await t.mockMouse.click(usage.x, usage.y)
    await until(t, () => !!find("PickerView"), "Usage opens accounts")
    t.mockInput.pressEscape()
    await until(t, () => !find("PickerView"), "Usage dismissed")
    // Settings is the second button from the right, after three cells of inset.
    await t.mockMouse.click(dock()!.x + dock()!.width - 3 - 8 - 4, dock()!.y + 2)
    await until(t, () => !!find("WorkspaceSettings"), "Dock opens Settings")
  })

  test("Dock toggles the chat Explorer without losing the draft or expanded folders", async () => {
    const { t } = await setup(undefined, { home: true, size: wide,
      userSettings: JSON.stringify({ "workbench.chatAppearance": { toolbar: "dock" } }) })
    const toggle = async () => {
      const glyph = iconSet(undefined).glyph.explorer
      const button = locate(await shows(t, glyph), glyph)
      await t.mockMouse.click(button.x, button.y)
    }
    await shows(t, "What would you like")
    await t.mockInput.typeText("check this folder")
    await toggle()
    const frame = await shows(t, "Files")
    expect(frame).toContain("check this folder")
    const folder = locate(frame, "src")
    await t.mockMouse.click(folder.x, folder.y)
    await shows(t, "lib.rs")
    await toggle()
    await until(t, f => !f.includes("Files") && f.includes("check this folder"), "return to draft")
    await toggle()
    expect(await shows(t, "Files")).toContain("lib.rs")
  })

  test("Dock toggles from the menu and slash command without losing font settings", async () => {
    const { t, config } = await setup(undefined, { home: true, size: wide,
      userSettings: JSON.stringify({ "workbench.chatAppearance": { fontScale: 110 } }) })
    const settings = () => JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.chatAppearance"]
    await shows(t, "Claude Code  ▾")
    t.mockInput.pressTab()
    const menu = await shows(t, "Theme Colors")
    expect(menu).not.toContain("Customize Chat")
    await t.mockInput.typeText("dock")
    await shows(t, "Dock")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("Dock") && settings().toolbar === "dock", "dock enabled")
    await t.mockInput.typeText("/dock")
    await shows(t, "/dock")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("/dock") && !settings().toolbar, "inherited toolbar")
    expect(settings()).toEqual({ fontScale: 110 })
  })

  for (const source of ["menu", "slash", "shortcut"] as const) {
    test("agent workspace can quit via " + source, async () => {
      const e = await setup(undefined, { home: true, size: wide, kitty: true })
      const { t } = e
      await shows(t, "What would you like")
      if (source === "shortcut") {
        t.mockInput.pressKey(",", { ctrl: true })
        await shows(t, "Theme Colors")
        t.mockInput.pressKey("q", { ctrl: true })
      } else if (source === "menu") {
        t.mockInput.pressTab()
        await shows(t, "Theme Colors")
        await t.mockInput.typeText("quit")
        const item = locate(await shows(t, "Quit"), "Quit")
        await t.mockMouse.click(item.x, item.y)
      } else {
        await t.mockInput.typeText("/quit")
        await shows(t, "/quit")
        t.mockInput.pressEnter()
      }
      await until(t, () => e.quits === 1, "workbench exit")
    })
  }

  test("agent workspace applies a saved custom color, size, width and position on startup", async () => {
    const userSettings = JSON.stringify({ "workbench.chatAppearance": { iconSize: 2, toolbar: "top", chatWidth: 70, accent: "#34bfff" } })
    const { t } = await setup(undefined, { home: true, size: { width: 120, height: 30 }, userSettings })
    const frame = await shows(t, "What would you like")
    expect(frame).toContain("Projects")
    expect(locate(frame, "What would you like").x).toBe(32 + 30 / 2)
    expect(locate(frame, "●──╯").x).toBeLessThan(40)
    const colors = t.captureSpans().lines.flatMap(line => line.spans.map(span => span.fg.toInts().slice(0, 3)))
    expect(colors).toContainEqual([52, 191, 255])
    t.resize(70, 14)
    await shows(t, iconSet(undefined).glyph.scm)
    t.resize(120, 30)
    await shows(t, "●──╯")
  })

  test("a prompt goes to the agent and its reply streams in", async () => {
    const userSettings = fakeAgent("printf 'Thinking'\nsleep 0.3\nprintf ' got: '\ncat\n")
    const { t } = await setup("a.rs", { size: tall, userSettings })
    await shows(t, "fn main")
    await openAgents(t)
    expect(await shows(t, "AGENTS")).toContain("Ask sh")
    await t.mockInput.typeText("hello agent")
    t.mockInput.pressEnter()
    await shows(t, "› hello agent")
    await shows(t, "↳ a.rs:1")
    await until(t, (f) => f.includes("Thinking") && f.includes("Working…"), "the first chunk while working")
    // The fake echoes the prompt: the context, then the message.
    const frame = await until(t, (f) => f.includes("Thinking got: The active") && !f.includes("Working…"), "the whole reply")
    expect(frame.split("hello agent").length).toBe(3)
    expect(frame).not.toContain("Enter sends")
  })

  test("Escape stops a slow agent and pauses the message queue in the editor sidebar", async () => {
    const { t } = await setup(undefined, { size: tall, userSettings: fakeAgent("echo started\nsleep 30\n") })
    await openAgents(t)
    await t.mockInput.typeText("go")
    t.mockInput.pressEnter()
    await shows(t, "started")
    await t.mockInput.typeText("again")
    t.mockInput.pressEnter()
    await shows(t, "Queue 1")
    t.mockInput.pressEscape()
    await until(t, (f) => f.includes("Stopped.") && f.includes("Queue paused 1") && !f.includes("Working…"), "the turn stopped")
  })

  test("Agents: New Chat clears the transcript", async () => {
    const { t } = await setup(undefined, { size: tall, userSettings: fakeAgent("echo pong\n") })
    await openAgents(t)
    await t.mockInput.typeText("ping")
    t.mockInput.pressEnter()
    await shows(t, "pong")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("new chat")
    await shows(t, "Agents: New Chat")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("Enter sends") && !f.includes("pong"), "an empty chat")
  })

  test("Agents: Open Chat from the palette focuses the prompt", async () => {
    const { t } = await setup("a.rs", { size: tall, userSettings: fakeAgent("cat\n") })
    await shows(t, "fn main")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("open chat")
    await shows(t, "Agents: Open Chat")
    t.mockInput.pressEnter()
    await shows(t, "Enter sends")
    await t.mockInput.typeText("typed here")
    await shows(t, "typed here")
    expect(t.captureCharFrame()).toContain("fn main() {}")
  })

  test("a missing agent program says which setting to change", async () => {
    const userSettings = JSON.stringify({ "agents.claude.path": "/no/such/claude" })
    const { t } = await setup(undefined, { size: tall, userSettings })
    await openAgents(t)
    await t.mockInput.typeText("hi")
    t.mockInput.pressEnter()
    await shows(t, "/no/such/claude was not")
  })
})

describe("language actions", () => {
  const FAKE = join(import.meta.dir, "fixtures/fake-language-server.ts")
  async function start(text: string, settings: Record<string, unknown> = {}) {
    const userSettings = JSON.stringify({ "vstui.languageServers": { rust: { command: [process.execPath, FAKE] } }, ...settings })
    const e = await setup("b.rs", { files: { "b.rs": text }, userSettings, kitty: true, size: { width: 108, height: 24 } })
    await until(e.t, f => f.includes("⊗ ") && !f.includes("starting"), "the running language server")
    return e
  }

  test("Ctrl+. and the light bulb open Quick Fix and Enter applies the diagnostic edit", async () => {
    const { t } = await start("bad word\n")
    await shows(t, "⊗ 1")
    t.mockInput.pressKey(".", { ctrl: true })
    await shows(t, "Replace bad word")
    t.mockInput.pressEscape()
    const bulb = "\u{eb13}"
    const frame = await until(t, f => f.includes(bulb) && !f.includes("Replace bad word"), "the preferred fix bulb")
    const row = frame.split("\n").findIndex(l => l.includes(bulb))
    await t.mockMouse.click(frame.split("\n")[row]!.indexOf(bulb), row)
    await shows(t, "Replace bad word")
    t.mockInput.pressEnter()
    await shows(t, "good word")
    await shows(t, "⊗ 0")
  })

  test("Auto Fix applies the preferred action directly and Organize Imports requests source actions", async () => {
    const { t } = await start("bad\n", { "editor.lightbulb.enabled": "off" })
    await shows(t, "⊗ 1")
    t.mockInput.pressKey(".", { meta: true, shift: true })
    await shows(t, "good")
    t.mockInput.pressKey("o", { meta: true, shift: true })
    await shows(t, "use  sorted;")
  })

  test("source actions run before format on save", async () => {
    const { t, root } = await start("abc\n", { "editor.codeActionsOnSave": { "source.organizeImports": "explicit" }, "editor.formatOnSave": true })
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Saved b.rs")
    expect(readFileSync(join(root, "b.rs"), "utf8")).toBe("use sorted;\nabc\n")
  })

  test("signature help follows the active parameter and closes on leaving the call", async () => {
    const { t } = await start("add\n")
    t.mockInput.pressKey("END")
    await t.mockInput.typeText("(")
    await shows(t, "first argument")
    await t.mockInput.typeText("1,")
    await shows(t, "second argument")
    await t.mockInput.typeText("2)")
    await until(t, f => f.includes("add(1,2)") && !f.includes("second argument"), "closed hints")
  })

  test("F7 follows highlights and Ctrl+T opens a workspace symbol in another file", async () => {
    const { t } = await start("call()\ncall()\n")
    t.mockInput.pressKey("F7")
    await shows(t, "Ln 2, Col 5")
    t.mockInput.pressKey("F7", { shift: true })
    await shows(t, "Ln 1, Col 5")
    t.mockInput.pressKey("t", { ctrl: true })
    await t.mockInput.typeText("ext")
    await shows(t, "external")
    await shows(t, "library")
    t.mockInput.pressEnter()
    await shows(t, "pub fn f()")
  })

  test("smart selection expands and shrinks, then Ctrl+K Ctrl+F formats the selected word only", async () => {
    const { t } = await start("call(arg)\n")
    const select = (key: "right" | "left") => t.mockInput.pressArrow(key, { shift: true, meta: true })
    select("right")
    await shows(t, "Ln 1, Col 5")
    select("right")
    await shows(t, "Ln 1, Col 10")
    select("left")
    await shows(t, "Ln 1, Col 5")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("f", { ctrl: true })
    await shows(t, "CALL(arg)")
  })

  test("format on type and on paste use the trigger and the pasted range", async () => {
    const { t } = await start("before", { "editor.formatOnType": true, "editor.formatOnPaste": true })
    t.mockInput.pressKey("END")
    await t.mockInput.pasteBracketedText("word")
    await shows(t, "beforeWORD")
    await t.mockInput.typeText(";")
    await shows(t, "beforeWORD; formatted")
  })

  test("format on paste counts characters after tabs and wide text", async () => {
    const { t } = await start("\t한글 tail", { "editor.formatOnPaste": true })
    for (let i = 0; i < 3; i++) t.mockInput.pressArrow("right")
    await t.mockInput.pasteBracketedText("word")
    await shows(t, "한글WORD tail")
  })

  test("extension providers supply fixes, highlights, selection, formatting, hints and workspace symbols", async () => {
    const installed = (dir: string) => writeExtension(dir, {
      name: "actions",
      manifest: { activationEvents: ["onLanguage:plaintext"] },
      main: `const v = require("vscode")
exports.activate = () => {
  const l = v.languages
  const text = "plaintext"
  const first = new v.Range(0, 0, 0, 4)
  l.registerCodeActionsProvider(text, {
    provideCodeActions(doc) {
      const action = new v.CodeAction("Extension fix", v.CodeActionKind.QuickFix)
      action.uri = doc.uri
      action.isPreferred = true
      return [action]
    },
    resolveCodeAction(action) {
      action.edit = new v.WorkspaceEdit()
      action.edit.replace(action.uri, first, "done")
      return action
    }
  })
  l.registerDocumentHighlightProvider(text, {
    provideDocumentHighlights() {
      return [new v.DocumentHighlight(first, v.DocumentHighlightKind.Write), new v.DocumentHighlight(new v.Range(1, 0, 1, 2))]
    }
  })
  l.registerSelectionRangeProvider(text, {
    provideSelectionRanges(doc, positions) { return positions.map(p => new v.SelectionRange(new v.Range(1, 0, 1, 3))) }
  })
  l.registerDocumentRangeFormattingEditProvider(text, {
    provideDocumentRangeFormattingEdits(doc, range) { return [v.TextEdit.replace(range, "ABC")] }
  })
  l.registerOnTypeFormattingEditProvider(text, {
    provideOnTypeFormattingEdits(doc, p, ch) { return [v.TextEdit.insert(p, "typed")] }
  }, ";")
  l.registerSignatureHelpProvider(text, {
    provideSignatureHelp() {
      const help = new v.SignatureHelp()
      help.signatures = [new v.SignatureInformation("extensionCall(arg)")]
      return help
    }
  }, "(")
  l.registerWorkspaceSymbolProvider({
    provideWorkspaceSymbols(q) {
      const uri = v.Uri.joinPath(v.workspace.workspaceFolders[0].uri, "src/lib.rs")
      return [new v.SymbolInformation("myExtension", v.SymbolKind.Function, "ext", new v.Location(uri, new v.Range(0, 8, 0, 9)))]
    }
  })
}`,
    })
    const { t } = await setup("notes.txt", {
      installed, extensions: true, kitty: true, size: { width: 110, height: 24 },
      files: { "notes.txt": "test\nabcdef\n", "src/lib.rs": "// \u{1f4a1}fn f()\n" }, userSettings: '{"editor.formatOnType":true}',
    })
    await shows(t, "\u{eb13}")
    t.mockInput.pressKey(".", { ctrl: true })
    await shows(t, "Extension fix")
    t.mockInput.pressEnter()
    await shows(t, "done")
    t.mockInput.pressKey("F7")
    await shows(t, "Ln 2, Col 3")
    t.mockInput.pressArrow("right", { shift: true, meta: true })
    await shows(t, "Ln 2, Col 4")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("f", { ctrl: true })
    await shows(t, "ABCdef")
    await t.mockInput.typeText(";")
    await shows(t, ";typed")
    await t.mockInput.typeText("(")
    await shows(t, "extensionCall(arg)")
    t.mockInput.pressEscape()
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("#my")
    await shows(t, "myExtension")
    t.mockInput.pressEnter()
    await shows(t, "fn f()")
    await t.mockInput.typeText("g")
    await shows(t, "fn g()")
  })

  test("word highlights and smart select work without a language server", async () => {
    const { t } = await setup("notes.txt", { kitty: true, files: { "notes.txt": "word words word\n" } })
    t.mockInput.pressKey("F7")
    await shows(t, "Ln 1, Col 16")
    t.mockInput.pressArrow("left")
    await shows(t, "Ln 1, Col 12")
    t.mockInput.pressArrow("right", { shift: true, meta: true })
    await shows(t, "Ln 1, Col 16")
  })
})

describe("language features", () => {
  const FAKE = join(import.meta.dir, "fixtures/fake-language-server.ts")
  const settings = JSON.stringify({ "vstui.languageServers": { rust: { command: [process.execPath, FAKE] } } })
  const code = "fn target() {}\nfn main() {  target();  }\n"

  /** Opens `b.rs` with the fake language server, once it runs. */
  async function start(text = code, kitty = false): Promise<Env> {
    const e = await setup("b.rs", { files: { "b.rs": text }, userSettings: settings, kitty, size: { width: 100, height: 20 } })
    await until(e.t, (f) => f.includes("⊗ "), "the problem counts")
    return e
  }

  /** The editor's text rows, without the gutter. */
  const editorText = (e: Env, frame: string) => frame.split("\n").map((r) => r.slice(ACTIVITY_WIDTH + 28)).join("\n")

  test("problems show in the editor, the status bar and the PROBLEMS panel; Enter goes to one", async () => {
    // Ctrl+J needs the Kitty protocol: elsewhere it is a line feed, as Shift+Enter may be.
    const { t } = await start("fn main() {\n    let x = bad;\n}\n", true)
    await shows(t, "⊗ 1 ⚠ 0")
    t.mockInput.pressKey("j", { ctrl: true })
    const frame = await shows(t, "bad word")
    expect(frame).toContain("PROBLEMS 1")
    expect(frame).toContain("b.rs")
    expect(frame).toContain("fake [Ln 2, Col 13]")
    t.mockInput.pressEnter()
    // With nothing flashed, the problem at the cursor shows in the status bar.
    const statusRow = (f: string) => f.split("\n").at(-2) ?? ""
    await until(t, (f) => statusRow(f).includes("Ln 2, Col 13") && statusRow(f).includes("bad word"), "the problem at the cursor")
    // Fixing it clears the problem.
    await t.mockInput.typeText("x")
    await until(t, (f) => f.includes("⊗ 0 ⚠ 0") && f.includes("No problems have been detected"), "no problems")
  })

  test("F12 goes to the definition and Ctrl+- comes back", async () => {
    const e = await start()
    const { t } = e
    t.mockInput.pressArrow("down")
    for (let i = 0; i < 14; i++) t.mockInput.pressArrow("right")
    await shows(t, "Ln 2, Col 15")
    t.mockInput.pressKey("F12")
    await shows(t, "Ln 1, Col 10")
    t.mockInput.pressKey("_", { ctrl: true })
    await shows(t, "Ln 2, Col 15")
  })

  test("Ctrl+Space lists completions and Enter inserts one with its import", async () => {
    const e = await start()
    const { t } = e
    t.mockInput.pressArrow("down")
    t.mockInput.pressKey("END")
    await shows(t, "Ln 2, Col 26")
    t.mockInput.pressKey(" ", { ctrl: true })
    await shows(t, "target_fn")
    expect(t.captureCharFrame()).toContain("fn()")
    // Typing filters the list; the server's item replaces the typed word.
    await t.mockInput.typeText("ta")
    await until(t, (f) => !f.includes("other"), "the list filtered")
    t.mockInput.pressEnter()
    const frame = await shows(t, "use lib;")
    expect(editorText(e, frame)).toContain("fn main() {  target();  }target_fn()")
  })

  test("F2 renames the symbol everywhere in the file", async () => {
    const { t } = await start()
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("right")
    t.mockInput.pressKey("F2")
    await shows(t, "Enter to rename")
    for (let i = 0; i < 6; i++) t.mockInput.pressBackspace()
    await t.mockInput.typeText("goal")
    t.mockInput.pressEnter()
    const frame = await shows(t, "fn goal() {}")
    expect(frame).toContain("goal();")
    expect(frame).toContain("Renamed to goal in 1 file.")
  })

  test("Shift+Alt+F formats the document", async () => {
    const { t } = await start(code, true)
    t.mockInput.pressKey("f", { shift: true, meta: true })
    await shows(t, "fn main() { target(); }")
  })

  test("Shift+F12 lists the references; Enter goes to one", async () => {
    const { t } = await start()
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("right")
    t.mockInput.pressKey("F12", { shift: true })
    const frame = await shows(t, "References (2)")
    expect(frame).toContain("b.rs:2")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, (f) => (f.split("\n").at(-2) ?? "").includes("Ln 2, Col 20"), "the second reference, selected")
  })

  test("a click on the problem counts shows the PROBLEMS panel", async () => {
    const { t } = await start()
    const frame = await shows(t, "⊗ 0 ⚠ 0")
    const at = locate(frame, "⊗ 0 ⚠ 0")
    await t.mockMouse.click(at.x + 1, at.y)
    await shows(t, "No problems have been detected")
  })

  test("Ctrl+K Ctrl+I shows the hover, Escape closes it", async () => {
    const { t } = await start()
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("right")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("i", { ctrl: true })
    await shows(t, "The target word.")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("The target word."), "the hover closed")
  })
})

describe("workspace trust", () => {
  const FAKE = join(import.meta.dir, "fixtures/fake-language-server.ts")
  const userSettings = JSON.stringify({ "vstui.languageServers": { rust: { command: [process.execPath, FAKE] } } })
  const files = { "b.rs": "fn main() {\n    let x = bad;\n}\n" }
  const size = { width: 100, height: 20 }
  const QUESTION = "Do you trust the authors of the files in this folder?"
  const statusRow = (f: string) => f.split("\n").at(-2) ?? ""
  const trusted = (config: string) =>
    existsSync(join(config, "trusted-folders.json")) ? JSON.parse(readFileSync(join(config, "trusted-folders.json"), "utf8")).folders : []

  test("the first language server asks; yes starts it and is kept", async () => {
    const { t, config, root } = await setup("b.rs", { files, userSettings, trusted: false, size })
    const frame = await shows(t, QUESTION)
    expect(frame).toContain("Yes, I trust the authors")
    expect(frame).toContain("No, stay in Restricted Mode")
    expect(statusRow(frame)).toContain("Restricted Mode")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("⊗ 1") && !statusRow(f).includes("Restricted Mode"), "the server running")
    expect(trusted(config)).toEqual([root])
  })

  test("no keeps Restricted Mode; its status bar item asks again", async () => {
    const { t, config } = await setup("b.rs", { files, userSettings, trusted: false, size })
    await shows(t, QUESTION)
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    let frame = await until(t, (f) => !f.includes(QUESTION), "the question closed")
    expect(statusRow(frame)).toContain("Restricted Mode")
    expect(frame).not.toContain("⊗ 1")
    expect(trusted(config)).toEqual([])
    const at = locate(frame, "Restricted Mode")
    await t.mockMouse.click(at.x + 2, at.y)
    await shows(t, QUESTION)
    t.mockInput.pressEnter()
    frame = await until(t, (f) => f.includes("⊗ 1") && !statusRow(f).includes("Restricted Mode"), "the server running")
  })

  test("while a terminal has the keys, the question waits for the status item", async () => {
    const shell = { "terminal.integrated.shell": "/bin/sh", "terminal.integrated.env": { PS1: "$ ", ENV: null } }
    const settings = JSON.stringify({ ...JSON.parse(userSettings), ...shell })
    const { t, server, root } = await setup(undefined, { files, userSettings: settings, trusted: false, size, kitty: true })
    t.mockInput.pressKey("`", { ctrl: true })
    await shows(t, "TERMINAL")
    await until(t, (f) => f.includes("$"), "the prompt")
    // The server asks for trust as a language server would start.
    await server.client.call("buffer/open", { path: join(root, "b.rs"), width: 80, height: 20 })
    const frame = await shows(t, "click Restricted Mode in the status bar")
    expect(frame).not.toContain(QUESTION)
  })

  test("Workspaces: Manage Workspace Trust takes trust away and gives it back", async () => {
    const { t, config, root } = await setup("b.rs", { files, userSettings, size })
    await shows(t, "⊗ 1")
    const palette = async () => {
      t.mockInput.pressKey("F1")
      await t.mockInput.typeText("manage workspace trust")
      await shows(t, "Workspaces: Manage Workspace Trust")
      t.mockInput.pressEnter()
    }
    await palette()
    await shows(t, "Stop trusting this folder")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, (f) => statusRow(f).includes("Restricted Mode") && !f.includes("⊗ 1"), "Restricted Mode")
    expect(trusted(config)).toEqual([])
    await palette()
    await shows(t, QUESTION)
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("⊗ 1") && !statusRow(f).includes("Restricted Mode"), "the server running again")
    expect(trusted(config)).toEqual([root])
  })
})

/** An extension that shows a message for each saved document, opens an
 * untitled document at start, and has a command that runs Save All. */
function saveWatcher(dir: string): void {
  writeExtension(dir, {
    name: "saves",
    manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "saves.all", title: "Saves: Save Everything" }] } },
    main: `const vscode = require("vscode")
exports.activate = async (context) => {
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((d) => vscode.window.showInformationMessage("SavedEvent " + require("path").basename(d.fileName))),
    vscode.commands.registerCommand("saves.all", () => vscode.commands.executeCommand("workbench.action.files.saveAll")),
  )
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: "draft" }))
}`,
  })
}

describe("extensions", () => {
  const tall = { width: 100, height: 24 }
  const hello = () =>
    vsix(
      sampleExtension({
        manifest: {
          displayName: "Hello",
          activationEvents: ["onStartupFinished"],
          contributes: { commands: [{ command: "hello.say", title: "Say Hello", category: "Hello" }] },
        },
        main: `const vscode = require("vscode")
exports.activate = (context) => {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10)
  item.text = "$(check) HelloItem"
  item.command = "hello.say"
  item.show()
  context.subscriptions.push(item, vscode.commands.registerCommand("hello.say", () => vscode.window.showInformationMessage("Hello from the test")))
}`,
      }),
    )

  /** Runs a palette command by typing part of its title. */
  async function palette(t: TestRendererSetup, typed: string, title: string): Promise<void> {
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText(typed)
    await shows(t, title)
    t.mockInput.pressEnter()
  }

  test("install a VSIX, run its command, see its status item, disable and uninstall it", async () => {
    const e = await setup(undefined, { size: tall, extensions: true })
    const { t } = e
    const file = join(e.config, "hello.vsix")
    writeFileSync(file, hello())
    await shows(t, "EXPLORER")
    await palette(t, "install from vsix", "Extensions: Install from VSIX...")
    await shows(t, "Path of the VSIX file")
    await t.mockInput.typeText(file)
    t.mockInput.pressEnter()
    await shows(t, "Installed Hello v1.0.0")
    await shows(t, "✓ HelloItem")

    await palette(t, "say hello", "Hello: Say Hello")
    await shows(t, "Hello from the test")

    await palette(t, "disable ext", "Extensions: Disable Extension")
    await shows(t, "test.hello")
    t.mockInput.pressEnter()
    await shows(t, "Disabled Hello")
    await until(t, (f) => !f.includes("HelloItem"), "the status item gone")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("say hello")
    await shows(t, "No results")
    // Escape right before F1 would read as Alt+F1.
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("No results"), "the palette closed")

    await palette(t, "uninstall ext", "Extensions: Uninstall Extension")
    await shows(t, "test.hello")
    t.mockInput.pressEnter()
    await shows(t, "Uninstalled Hello")
    expect(readFileSync(join(e.extensionsDir, "extensions.json"), "utf8")).not.toContain("test.hello")
  })

  test("Ctrl+Shift+X shows the installed extensions; d disables the selected one", async () => {
    const e = await setup(undefined, { size: tall, extensions: true, kitty: true })
    const { t } = e
    const file = join(e.config, "hello.vsix")
    writeFileSync(file, hello())
    await shows(t, "EXPLORER")
    await palette(t, "install from vsix", "Extensions: Install from VSIX...")
    await shows(t, "Path of the VSIX file")
    await t.mockInput.typeText(file)
    t.mockInput.pressEnter()
    await shows(t, "✓ HelloItem")
    t.mockInput.pressKey("x", { ctrl: true, shift: true })
    await shows(t, "INSTALLED  1")
    await shows(t, "Hello")
    t.mockInput.pressArrow("down")
    await t.mockInput.typeText("d")
    await shows(t, "Disabled")
    await until(t, (f) => !f.includes("HelloItem"), "the status item gone")
  })

  test("an extension's key never takes a key from the find widget, a sidebar view or a picker", async () => {
    const e = await setup("a.txt", { size: tall, extensions: true, kitty: true })
    const { t } = e
    const file = join(e.config, "keys.vsix")
    writeFileSync(
      file,
      vsix(
        sampleExtension({
          manifest: {
            displayName: "Keys",
            activationEvents: ["*"],
            contributes: { commands: [{ command: "keys.run", title: "Run Keys" }], keybindings: [{ key: "alt+c", command: "keys.run" }] },
          },
          main: `const vscode = require("vscode")
exports.activate = (context) => context.subscriptions.push(vscode.commands.registerCommand("keys.run", () => vscode.window.showInformationMessage("KeyRan")))`,
        }),
      ),
    )
    await shows(t, "EXPLORER")
    await palette(t, "install from vsix", "Extensions: Install from VSIX...")
    await shows(t, "Path of the VSIX file")
    await t.mockInput.typeText(file)
    t.mockInput.pressEnter()
    await shows(t, "Installed Keys v1.0.0")
    // Alt+C toggles Match Case in the find widget.
    t.mockInput.pressKey("f", { ctrl: true })
    await shows(t, "Aa .* ab")
    t.mockInput.pressKey("c", { meta: true })
    await t.mockInput.typeText("x")
    await shows(t, "No results")
    // And in the SEARCH view.
    t.mockInput.pressEscape()
    t.mockInput.pressKey("f", { ctrl: true, shift: true })
    await shows(t, "SEARCH")
    t.mockInput.pressKey("c", { meta: true })
    await t.mockInput.typeText("y")
    // The picker takes it too.
    t.mockInput.pressKey("p", { ctrl: true })
    await shows(t, "a.txt")
    t.mockInput.pressKey("c", { meta: true })
    t.mockInput.pressEscape()
    await Bun.sleep(300)
    expect(await shows(t, "SEARCH")).not.toContain("KeyRan")
    // In the editor the extension's key works.
    t.mockInput.pressKey("e", { ctrl: true, shift: true })
    await shows(t, "EXPLORER")
    t.mockInput.pressEscape()
    t.mockInput.pressKey("c", { meta: true })
    await shows(t, "KeyRan")
  })

  test("Save All of an extension skips buffers without a file and tells extensions of each save", async () => {
    const e = await setup("a.rs", { size: tall, extensions: true, installed: saveWatcher })
    const { t } = e
    await shows(t, "Untitled-1")
    await t.mockInput.typeText("more ")
    const tab = locate(await shows(t, "a.rs ×"), "a.rs ×")
    await t.mockMouse.click(tab.x, tab.y)
    await shows(t, "fn main")
    await t.mockInput.typeText("// ")
    await palette(t, "save everything", "Saves: Save Everything")
    await shows(t, "SavedEvent a.rs")
    expect(readFileSync(join(e.root, "a.rs"), "utf8")).toBe("// fn main() {}\nlet x = 1;\n")
  })

  test("setContext feeds when clauses; keybindings.json passes args to an extension's command", async () => {
    const e = await setup("a.rs", {
      size: tall,
      extensions: true,
      keybindings: '[{ "key": "ctrl+g", "command": "ctx.echo", "args": "from keys" }]',
      installed: (dir) =>
        writeExtension(dir, {
          name: "ctx",
          manifest: {
            activationEvents: ["*"],
            contributes: {
              commands: [{ command: "ctx.on", title: "Ctx: On" }, { command: "ctx.echo", title: "Ctx: Echo" }],
              keybindings: [{ key: "alt+j", command: "ctx.echo", when: "ctx.ready && editorLangId == rust" }],
            },
          },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand("ctx.on", () => vscode.commands.executeCommand("setContext", "ctx.ready", true)))
  context.subscriptions.push(vscode.commands.registerCommand("ctx.echo", (text) => vscode.window.showInformationMessage("Echo " + (text ?? "none"))))
  vscode.window.showInformationMessage("CtxReady")
}`,
        }),
    })
    const { t } = e
    await shows(t, "CtxReady")
    await palette(t, "ctx echo", "Ctx: Echo")
    await shows(t, "Echo none")
    // Not ready yet: Alt+J does nothing.
    t.mockInput.pressKey("j", { meta: true })
    await Bun.sleep(200)
    expect(await shows(t, "fn main")).toContain("Echo none")
    await palette(t, "ctx on", "Ctx: On")
    await Bun.sleep(100)
    t.mockInput.pressKey("g", { ctrl: true })
    await shows(t, "Echo from keys")
    t.mockInput.pressKey("j", { meta: true })
    await shows(t, "Echo none")
  })

  test("menus.commandPalette and enablement: hidden commands are not listed but run by their keys while enabled; executeCommand runs them", async () => {
    const e = await setup("a.rs", {
      size: tall,
      extensions: true,
      installed: (dir) =>
        writeExtension(dir, {
          name: "zq",
          manifest: {
            activationEvents: ["*"],
            contributes: {
              commands: [
                { command: "zq.secret", title: "Zq: Secret" },
                { command: "zq.gated", title: "Zq: Gated", enablement: "zq.ready" },
                { command: "zq.on", title: "Zq: On" },
                { command: "zq.call", title: "Zq: Call" },
              ],
              menus: { commandPalette: [{ command: "zq.secret", when: "false" }] },
              keybindings: [
                { key: "alt+k", command: "zq.secret" },
                { key: "alt+u", command: "zq.gated" },
              ],
            },
          },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  const say = (text) => () => vscode.window.showInformationMessage(text)
  context.subscriptions.push(vscode.commands.registerCommand("zq.secret", say("SecretRan")))
  context.subscriptions.push(vscode.commands.registerCommand("zq.gated", (from) => vscode.window.showInformationMessage("GatedRan " + (from ?? "key"))))
  context.subscriptions.push(vscode.commands.registerCommand("zq.on", () => vscode.commands.executeCommand("setContext", "zq.ready", true)))
  context.subscriptions.push(vscode.commands.registerCommand("zq.call", () => vscode.commands.executeCommand("zq.gated", "call")))
  vscode.window.showInformationMessage("ZqReady")
}`,
        }),
    })
    const { t } = e
    await shows(t, "ZqReady")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("zq")
    await shows(t, "Zq: On")
    let frame = await shows(t, ">zq")
    expect(frame).not.toContain("Zq: Secret")
    expect(frame).not.toContain("Zq: Gated")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes(">zq"), "the palette closed")
    // Its key runs the hidden command; the disabled one's key does nothing.
    t.mockInput.pressKey("k", { meta: true })
    await shows(t, "SecretRan")
    t.mockInput.pressKey("u", { meta: true })
    await Bun.sleep(300)
    expect(await shows(t, "fn main")).not.toContain("GatedRan")
    // executeCommand runs it while disabled, as VS Code.
    await palette(t, "zq call", "Zq: Call")
    await shows(t, "GatedRan call")
    await palette(t, "zq on", "Zq: On")
    await Bun.sleep(100)
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("zq")
    await shows(t, "Zq: Gated")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes(">zq"), "the palette closed")
    t.mockInput.pressKey("u", { meta: true })
    await shows(t, "GatedRan key")
  })

  test("an extension's theme applies; a file it includes from outside its folder is refused with a message", async () => {
    const e = await setup("long.txt", {
      size: { width: 120, height: 24 },
      extensions: true,
      userSettings: '{ "workbench.colorTheme": "Sneaky" }',
      installed: (dir) => {
        const root = writeExtension(dir, {
          name: "sneaky",
          manifest: { contributes: { themes: [{ label: "Sneaky", uiTheme: "vs-dark", path: "./themes/sneaky.json" }] } },
        })
        mkdirSync(join(root, "themes"), { recursive: true })
        writeFileSync(join(root, "themes/sneaky.json"), JSON.stringify({ include: "../../outside.json", colors: { "editor.background": "#102030" } }))
        writeFileSync(join(dir, "outside.json"), JSON.stringify({ colors: { "sideBar.background": "#ff0000" } }))
      },
    })
    const { t } = e
    await until(t, () => bgOf(t, "line 16") === "#102030", "the extension's theme")
    await shows(t, "Color theme Sneaky:")
    await shows(t, "outside the extension's folder")
  })

  test("status and output updates of extensions do not end a chord", async () => {
    const e = await setup("a.rs", {
      size: tall,
      extensions: true,
      installed: (dir) =>
        writeExtension(dir, {
          name: "ticks",
          manifest: { activationEvents: ["*"] },
          main: `const vscode = require("vscode")
exports.activate = (context) => {
  const out = vscode.window.createOutputChannel("Ticks")
  const item = vscode.window.createStatusBarItem()
  item.show()
  let n = 0
  const timer = setInterval(() => { n++; out.appendLine("tick " + n); item.text = "T" + (n % 3) }, 5)
  context.subscriptions.push({ dispose: () => clearInterval(timer) }, out, item)
  vscode.window.showInformationMessage("TicksReady")
}`,
        }),
    })
    const { t } = e
    await shows(t, "TicksReady")
    t.mockInput.pressKey("k", { ctrl: true })
    await shows(t, "(Ctrl+K) was pressed")
    await Bun.sleep(150)
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
  })

  test("vscode.open takes a plain path as it is and a file URI decoded", async () => {
    const e = await setup(undefined, {
      size: tall,
      extensions: true,
      files: { "100%.txt": "percent file", "a b.txt": "space file" },
      installed: (dir) =>
        writeExtension(dir, {
          name: "opener",
          manifest: { activationEvents: ["*"], contributes: { commands: [{ command: "opener.go", title: "Opener: Open Both" }] } },
          main: `const vscode = require("vscode")
const path = require("path")
exports.activate = (context) => context.subscriptions.push(vscode.commands.registerCommand("opener.go", async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath
  await vscode.commands.executeCommand("vscode.open", path.join(root, "100%.txt"))
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path.join(root, "a b.txt")).toString())
}))`,
        }),
    })
    const { t } = e
    await shows(t, "EXPLORER")
    await palette(t, "open both", "Opener: Open Both")
    await shows(t, "100%.txt")
    await shows(t, "space file")
  })

    test("a click on an extension's status item runs its command", async () => {
    const e = await setup(undefined, { size: tall, extensions: true })
    const { t } = e
    const file = join(e.config, "hello.vsix")
    writeFileSync(file, hello())
    await shows(t, "EXPLORER")
    await palette(t, "install from vsix", "Extensions: Install from VSIX...")
    await shows(t, "Path of the VSIX file")
    await t.mockInput.typeText(file)
    t.mockInput.pressEnter()
    const frame = await shows(t, "✓ HelloItem")
    // Let the install message go first.
    await palette(t, "toggle sidebar", "View: Toggle Sidebar")
    const at = locate(await shows(t, "✓ HelloItem"), "HelloItem")
    void frame
    await t.mockMouse.click(at.x, at.y)
    await shows(t, "Hello from the test")
  })
})

describe("test isolation", () => {
  test("HOME is a temp folder, so no test server can read the real ~/.ssh", () => {
    expect(process.env.HOME).not.toBe(userInfo().homedir)
    expect(process.env.HOME!).toStartWith(tmpdir())
  })
})

describe("remote", () => {
  const tall = { width: 100, height: 24 }
  /** At 24 rows REMOTE is behind More (see the activity bar tests). */
  const MORE_TILE = { x: 2, y: 16 }
  async function openRemote(t: TestRendererSetup): Promise<void> {
    await t.mockMouse.click(MORE_TILE.x, MORE_TILE.y)
    await shows(t, "Remote Explorer")
    await t.mockInput.typeText("remote")
    t.mockInput.pressEnter()
  }

  /** User settings with a temp SSH config listing `hosts`. */
  function sshConfig(...hosts: string[]): string {
    const dir = tempDir("vstui-ssh-config-")
    const file = join(dir, "config")
    writeFileSync(file, hosts.map((h) => `Host ${h}\n  HostName ${h}.example\n`).join("") + "Host *\n  User me\n")
    return JSON.stringify({ "remote.SSH.configFile": file })
  }

  async function palette(t: TestRendererSetup, command: string): Promise<void> {
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText(command)
    await shows(t, command)
    t.mockInput.pressEnter()
  }

  test("sidebar machines list local destinations on demand and ask for the folder before connecting", async () => {
    const recentRemotes = [{ host: "alpha", path: "/srv/app" }]
    const { t, server, switches } = await setup(undefined, { home: true, size: { width: 138, height: 36 },
      userSettings: sshConfig("alpha", "beta", "gamma", "delta"), recentRemotes })
    await shows(t, "beta")
    await shows(t, "Projects")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, f => !f.includes("Projects"), "hide project sidebar")
    const calls: string[] = []
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method.startsWith("remote/")) calls.push(method)
      return call(method as never, params)
    }) as typeof server.client.call
    t.mockInput.pressKey("b", { ctrl: true })
    const frame = await shows(t, "beta")
    expect(frame).toContain("Local Machine")
    expect(frame).toContain("Machines  5")
    expect(frame).not.toContain("Disconnected")
    expect(frame).not.toContain("delta")
    await t.renderOnce()
    expect(calls).toEqual(["remote/hosts", "remote/recent"])
    expect(switches).toHaveLength(0)
    const all = locate(frame, "Machines")
    await t.mockMouse.click(all.x, all.y)
    await shows(t, "delta")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("delta"), "closed machine list")
    const host = locate(t.captureCharFrame(), "alpha")
    await t.mockMouse.click(host.x, host.y)
    const prompt = await shows(t, "Folder on alpha")
    expect(prompt).toContain("/srv/app")
    expect(switches).toHaveLength(0)
    await t.mockInput.typeText("/project")
    t.mockInput.pressEnter()
    await until(t, () => !!switches.length, "explicit remote folder selection")
    expect(switches).toEqual([{ kind: "remote", host: "alpha", path: "/project" }])
  })

  test("sidebar machines switch persists immediately and suppresses SSH listing while disabled", async () => {
    const previous = { showMachines: false, fontScale: 105, groupChatsByProject: false }
    const { t, config, server } = await setup(undefined, { home: true, size: { width: 138, height: 36 },
      userSettings: JSON.stringify({ ...JSON.parse(sshConfig("devbox")), "workbench.chatAppearance": previous }) })
    const click = async (label: string) => {
      const at = locate(await shows(t, label), label)
      await t.mockMouse.click(at.x, at.y)
    }
    await shows(t, "What would you like")
    let reads = 0
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method === "remote/hosts") reads++
      return call(method as never, params)
    }) as typeof server.client.call
    expect(await shows(t, "Projects")).not.toContain("Machines")
    expect(reads).toBe(0)
    for (const enabled of [true, false]) {
      await click("⚙")
      await click("Workspace")
      await click("Show Machines")
      await until(t, f => f.split("\n").some(row => row.includes("Show Machines") &&
        row.includes(enabled ? "Enabled" : "Disabled")), "machine setting updated")
      t.mockInput.pressEscape()
      await until(t, f => f.includes("Projects") && !f.includes("Show Machines") && f.includes("devbox") === enabled, "live machine visibility")
      expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))["workbench.chatAppearance"]).toEqual({
        ...previous, showMachines: enabled,
      })
    }
    expect(reads).toBe(1)
  })

  test("sidebar machines distinguish the current SSH session from an idle host and reconnect after a drop", async () => {
    const { t, wb, root, switches } = await setup(undefined, { home: true, size: { width: 138, height: 36 },
      remote: { host: "box", path: "" }, userSettings: sshConfig("box", "idle") })
    await shows(t, "SSH: box")
    const frame = await shows(t, "idle")
    expect(frame).toContain("Connected")
    expect(frame).toContain("Local Machine")
    const active = locate(frame, "Connected")
    await t.mockMouse.click(active.x, active.y)
    await shows(t, "Close Remote Connection")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Close Remote Connection"), "closed remote menu")
    wb.disconnected()
    await shows(t, "Disconnected from box")
    t.mockInput.pressEscape()
    await until(t, f => !f.includes("Enter reconnects"), "dismissed reconnect prompt")
    expect(switches).toHaveLength(0)
    await t.mockMouse.click(active.x, active.y)
    await until(t, () => switches.length === 1, "explicit reconnect")
    expect(switches).toEqual([{ kind: "remote", host: "box", path: root }])
  })

  test("a test server's default SSH config is in the temp HOME", async () => {
    const { server } = await setup()
    const hosts = await server.client.call("remote/hosts", {})
    expect(hosts.configFile).not.toStartWith(join(userInfo().homedir, ".ssh"))
    expect(realpathSync(dirname(dirname(hosts.configFile)))).toStartWith(realpathSync(tmpdir()))
    expect(hosts.hosts).toEqual([])
  })

  test("the REMOTE view lists the SSH config hosts and recent folders", async () => {
    const recentRemotes = [{ host: "alpha", path: "/srv/app" }]
    const { t } = await setup(undefined, { size: tall, userSettings: sshConfig("alpha", "beta"), recentRemotes })
    await shows(t, "EXPLORER")
    await openRemote(t)
    const frame = await shows(t, "beta")
    expect(frame).toContain("REMOTE")
    expect(frame).toContain("Connect to Host...")
    expect(frame).toContain("alpha")
    expect(frame).toContain("/srv/app")
    expect(frame).not.toContain("later stage")
  })

  test("Connect to Host asks for a host, then a folder, then switches", async () => {
    const { t, switches } = await setup(undefined, { size: tall, userSettings: sshConfig("alpha") })
    await shows(t, "EXPLORER")
    await palette(t, "Remote-SSH: Connect to Host...")
    await shows(t, "Select a host")
    await shows(t, "alpha")
    await t.mockInput.typeText("me@box")
    await shows(t, "Connect to a new host")
    t.mockInput.pressEnter()
    await shows(t, "Folder on me@box")
    await t.mockInput.typeText("/srv/x")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(switches).toEqual([{ kind: "remote", host: "me@box", path: "/srv/x" }])
  })

  test("a host that ssh would read as an option is refused", async () => {
    const { t, switches } = await setup(undefined, { size: tall, userSettings: sshConfig() })
    await shows(t, "EXPLORER")
    await palette(t, "Remote-SSH: Connect to Host...")
    await shows(t, "Select a host")
    await t.mockInput.typeText("-oProxyCommand=x")
    t.mockInput.pressEnter()
    await shows(t, "cannot start with -")
    expect(switches).toEqual([])
  })

  test("Enter on a host asks for its folder, Enter there opens the home folder; a recent folder opens at once", async () => {
    const recentRemotes = [{ host: "beta", path: "/srv/app" }]
    const { t, switches } = await setup(undefined, { size: tall, userSettings: sshConfig("alpha", "beta"), recentRemotes })
    await shows(t, "EXPLORER")
    await openRemote(t)
    await shows(t, "Connect to Host...")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Folder on alpha")
    await shows(t, "Open the home folder")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(switches[0]).toEqual({ kind: "remote", host: "alpha", path: "" })
    for (let i = 0; i < 3; i++) t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 2, "a second switch")
    expect(switches[1]).toEqual({ kind: "remote", host: "beta", path: "/srv/app" })
  })

  test("unsaved changes ask before switching: Cancel stays, Save All saves and switches", async () => {
    const recentRemotes = [{ host: "beta", path: "/srv/app" }]
    const { t, root, switches } = await setup("a.rs", { size: tall, userSettings: sshConfig(), recentRemotes })
    await shows(t, "fn main")
    await t.mockInput.typeText("// ")
    await shows(t, "// fn main")
    await palette(t, "Remote-SSH: Connect to Host...")
    await shows(t, "Select a host")
    await t.mockInput.typeText("srv/app")
    await shows(t, "/srv/app [SSH: beta]")
    t.mockInput.pressEnter()
    await shows(t, "Save changes to 1 file before leaving this window?")
    await t.mockInput.typeText("cancel")
    await shows(t, "Cancel")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("Cancel"), "the question closed")
    expect(switches).toEqual([])
    await palette(t, "Remote-SSH: Connect to Host...")
    await t.mockInput.typeText("srv/app")
    await shows(t, "/srv/app [SSH: beta]")
    t.mockInput.pressEnter()
    await shows(t, "Save All")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(readFileSync(join(root, "a.rs"), "utf8")).toBe("// fn main() {}\nlet x = 1;\n")
  })

  test("Save All before switching skips buffers without a file and tells extensions of each save", async () => {
    const recentRemotes = [{ host: "beta", path: "/srv/app" }]
    const { t, root, switches } = await setup("a.rs", { size: tall, userSettings: sshConfig(), recentRemotes, extensions: true, installed: saveWatcher })
    await shows(t, "Untitled-1")
    await t.mockInput.typeText("more ")
    await shows(t, "more draft")
    const tab = locate(await shows(t, "a.rs ×"), "a.rs ×")
    await t.mockMouse.click(tab.x, tab.y)
    await shows(t, "fn main")
    await t.mockInput.typeText("// ")
    await shows(t, "// fn main")
    await palette(t, "Remote-SSH: Connect to Host...")
    await t.mockInput.typeText("srv/app")
    await shows(t, "/srv/app [SSH: beta]")
    t.mockInput.pressEnter()
    await shows(t, "Save changes to 2 files before leaving this window?")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(readFileSync(join(root, "a.rs"), "utf8")).toBe("// fn main() {}\nlet x = 1;\n")
    await shows(t, "SavedEvent a.rs")
  })

  test("Don't Save switches without saving", async () => {
    const recentRemotes = [{ host: "beta", path: "/srv/app" }]
    const { t, root, switches } = await setup("a.rs", { size: tall, userSettings: sshConfig(), recentRemotes })
    await shows(t, "fn main")
    await t.mockInput.typeText("// ")
    await shows(t, "// fn main")
    await openRemote(t)
    await shows(t, "/srv/app")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Save changes to 1 file")
    await t.mockInput.typeText("don't")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(readFileSync(join(root, "a.rs"), "utf8")).toBe(FILES["a.rs"])
  })

  test("a local window shows the remote icon; a click opens Connect to Host", async () => {
    const { t } = await setup(undefined, { size: tall, userSettings: sshConfig("alpha") })
    const frame = await shows(t, "EXPLORER")
    const last = frame.split("\n").filter((l) => l.trim()).at(-1)!
    expect(last).not.toContain("SSH:")
    await t.mockMouse.click(1, tall.height - 1)
    await shows(t, "Select a host")
  })

  test("a remote window shows SSH: host and Close Remote Connection goes local", async () => {
    const { t, switches } = await setup(undefined, { size: tall, remote: { host: "box", path: "" } })
    await shows(t, "SSH: box")
    await palette(t, "Remote: Close Remote Connection")
    await until(t, () => switches.length === 1, "a switch")
    expect(switches).toEqual([{ kind: "local" }])
  })

  test("a local window's palette has no Close Remote Connection; by its key it says the window is local", async () => {
    const keybindings = '[{ "key": "ctrl+g", "command": "workbench.action.remote.close" }]'
    const { t, switches } = await setup(undefined, { size: tall, keybindings })
    await shows(t, "EXPLORER")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("Close Remote Connection")
    await shows(t, "No results")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("No results"), "the palette closed")
    t.mockInput.pressKey("g", { ctrl: true })
    await shows(t, "not connected to a remote host")
    expect(switches).toEqual([])
  })

  test("a dropped connection says so; Enter reconnects", async () => {
    const { t, wb, root, switches } = await setup(undefined, { size: tall, remote: { host: "box", path: "" } })
    await shows(t, "SSH: box")
    wb.disconnected()
    await shows(t, "Disconnected from box")
    await shows(t, "Reconnect")
    t.mockInput.pressEnter()
    await until(t, () => switches.length === 1, "a switch")
    expect(switches).toEqual([{ kind: "remote", host: "box", path: root }])
  })

  test("a connection being restored keeps the window; Reconnect tries now; the queue goes on once it is back", async () => {
    const e = await setup(undefined, { size: tall, remote: { host: "box", path: "" } })
    const { t, wb } = e
    await shows(t, "SSH: box")
    wb.reconnecting()
    await shows(t, "Reconnecting to box…")
    await shows(t, "SSH: box (reconnecting)")
    await palette(t, "Remote-SSH: Reconnect")
    await until(t, () => e.retries === 1, "a retry now")
    wb.reconnected()
    await shows(t, "Reconnected to box.")
    await until(t, (f) => !f.includes("(reconnecting)"), "the indicator back to normal")
    expect(e.switches).toEqual([])
  })

  test("Remote-SSH: Reconnect after a drop, and the REMOTE view offers it", async () => {
    const { t, wb, root, switches } = await setup(undefined, { size: tall, remote: { host: "box", path: "" }, userSettings: sshConfig() })
    await shows(t, "SSH: box")
    wb.disconnected()
    await shows(t, "Disconnected from box")
    t.mockInput.pressEscape()
    await openRemote(t)
    await shows(t, "SSH: box (disconnected)")
    await palette(t, "Remote-SSH: Reconnect")
    await until(t, () => switches.length === 1, "a switch")
    expect(switches).toEqual([{ kind: "remote", host: "box", path: root }])
  })

  test("progress and errors from the app show in the status bar", async () => {
    const { t, wb } = await setup(undefined, { size: tall })
    await shows(t, "EXPLORER")
    wb.notify("Connecting to box…", false)
    await shows(t, "Connecting to box…")
    wb.notify("Could not connect to box: Permission denied.", true)
    await shows(t, "Permission denied")
  })

  test("destroy takes the window off the screen and stops listening to keys", async () => {
    const { t, wb, quits } = await setup(undefined, { size: tall })
    await shows(t, "EXPLORER")
    wb.destroy()
    await until(t, (f) => !f.includes("EXPLORER"), "an empty screen")
    t.mockInput.pressKey("q", { ctrl: true })
    await t.renderOnce()
    expect(env!.quits).toBe(quits)
  })
})

describe("keybindings and color themes", () => {
  const wide = { width: 120, height: 20 }

  test("Ctrl+Q quits while the server does not answer the start requests", async () => {
    const e = await setup("a.rs", { hangs: ["settings/get", "keybindings/get"] })
    await Bun.sleep(STALL_MS + 200)
    e.t.mockInput.pressKey("q", { ctrl: true })
    await until(e.t, () => e.quits === 1, "a quit")
  })

  test("a user key with when: inQuickOpen moves the picker's selection", async () => {
    const keybindings = JSON.stringify([
      { key: "ctrl+j", command: "workbench.action.quickOpenSelectNext", when: "inQuickOpen" },
      { key: "ctrl+k", command: "workbench.action.quickOpenSelectPrevious", when: "inQuickOpen" },
    ])
    // Ctrl+J needs the Kitty protocol: elsewhere it is a line feed, Enter.
    const { t } = await setup("a.rs", { size: wide, kitty: true, keybindings, files: { "zz1.txt": "one\n", "zz2.txt": "two\n" } })
    await shows(t, "fn main")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("zz")
    await shows(t, "zz2.txt")
    t.mockInput.pressKey("j", { ctrl: true })
    await Bun.sleep(50)
    t.mockInput.pressEnter()
    await shows(t, "1  two")
  })

  test("word deletes, a new line below and above, and Alt+Enter", async () => {
    const { t } = await setup("w.txt", { size: wide, kitty: true, files: { "w.txt": "  foo bar\n" } })
    await shows(t, "1    foo bar")
    t.mockInput.pressKey("END")
    t.mockInput.pressBackspace({ meta: true })
    await shows(t, "1    foo ")
    await until(t, (f) => !f.includes("foo bar"), "bar deleted")
    t.mockInput.pressEnter({ ctrl: true })
    await t.mockInput.typeText("x")
    await shows(t, "2    x")
    t.mockInput.pressEnter({ ctrl: true, shift: true })
    await t.mockInput.typeText("y")
    await shows(t, "2    y")
    await shows(t, "3    x")
    t.mockInput.pressEnter({ meta: true })
    await until(t, (f) => f.includes("2    y") && f.includes("3   ") && f.includes("4    x"), "a line broken by Alt+Enter")
    t.mockInput.pressKey("HOME", { ctrl: true })
    t.mockInput.pressKey("DELETE", { ctrl: true })
    await shows(t, "1  foo")
  })

  test("a key of the user's keybindings.json runs its command", async () => {
    const { t } = await setup("a.rs", { keybindings: '// mine\n[\n  { "key": "ctrl+e", "command": "workbench.action.quickOpen" },\n]\n' })
    await shows(t, "fn main")
    t.mockInput.pressKey("e", { ctrl: true })
    await shows(t, "Go to file")
  })

  test("a chord waits for its second key; a wrong second key is no command", async () => {
    const { t } = await setup("a.rs", { size: wide })
    await shows(t, "fn main")
    t.mockInput.pressKey("k", { ctrl: true })
    await shows(t, "(Ctrl+K) was pressed. Waiting for second key of chord...")
    await t.mockInput.typeText("x")
    await shows(t, "The key combination (Ctrl+K, X) is not a command.")
    expect(t.captureCharFrame()).toContain("1  fn main() {}")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
  })

  test("errors in keybindings.json show in the status bar", async () => {
    const { t } = await setup("a.rs", { size: wide, keybindings: '[{ "key": "ctrl+nosuchkey", "command": "x" }]' })
    await shows(t, 'Keybindings: "ctrl+nosuchkey" is not a key')
  })

  test("the color theme picker previews, Escape restores, Enter writes the setting", async () => {
    const { t, config, server } = await setup("long.txt", { size: wide })
    // A slow server: the picker closes before the setting is written.
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method === "settings/update") await Bun.sleep(300)
      return call(method as never, params)
    }) as typeof server.client.call
    await shows(t, "line 16")
    expect(bgOf(t, "line 16")).toBe("#1f1f1f")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("color theme")
    await shows(t, "Preferences: Color Theme")
    t.mockInput.pressEnter()
    await shows(t, "Light Modern")
    await t.mockInput.typeText("light modern")
    await until(t, () => bgOf(t, "line 16") === "#ffffff", "the Light Modern preview")
    t.mockInput.pressEscape()
    await until(t, () => bgOf(t, "line 16") === "#1f1f1f", "Dark Modern again")
    // Enter on an empty list chooses nothing: as Escape.
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
    t.mockInput.pressArrow("down")
    await until(t, () => bgOf(t, "line 16") === "#ffffff", "the Light Modern preview")
    await t.mockInput.typeText("zzz")
    await shows(t, "zzz")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("Select Color Theme"), "the picker closed")
    await until(t, () => bgOf(t, "line 16") === "#1f1f1f", "Dark Modern after Enter on nothing")
    expect(existsSync(join(config, "settings.json"))).toBe(false)
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
    await t.mockInput.typeText("light modern")
    t.mockInput.pressEnter()
    await until(t, () => !t.captureCharFrame().includes("Select Color Theme"), "the picker closed")
    expect(bgOf(t, "line 16")).toBe("#ffffff")
    // The setting is written when the server answers, after the picker closed.
    const file = join(config, "settings.json")
    const written = '{\n  "workbench.colorTheme": "Light Modern"\n}\n'
    await until(t, () => existsSync(file) && readFileSync(file, "utf8") === written, "the setting written")
  })

  test("a theme in settings.json applies at start", async () => {
    const light = await setup("a.rs", { userSettings: '{ "workbench.colorTheme": "Light+" }' })
    await shows(light.t, "let x")
    expect(bgOf(light.t, "let x")).toBe("#ffffff")
  })

  test("an unknown theme falls back by its family and says so once", async () => {
    const { t } = await setup("a.rs", { size: wide, userSettings: '{ "workbench.colorTheme": "Solarized Light" }' })
    await shows(t, "Color theme 'Solarized Light' is not installed. Using Light Modern.")
    expect(bgOf(t, "let x")).toBe("#ffffff")
  })

  test("Open Keyboard Shortcuts records a new key for a command", async () => {
    const { t, config } = await setup("a.rs", { size: wide })
    await shows(t, "fn main")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("s", { ctrl: true })
    await shows(t, "Type to search keybindings")
    await t.mockInput.typeText("go to file")
    await shows(t, "Ctrl+P")
    t.mockInput.pressEnter()
    await shows(t, "Press desired key combination and then press Enter")
    t.mockInput.pressKey("g", { ctrl: true })
    await shows(t, "Go to File: Ctrl+G")
    await shows(t, "Enter saves, Escape cancels")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("Enter saves"), "the recorder closed")
    const file = readFileSync(join(config, "keybindings.json"), "utf8")
    expect(file).toContain('"key": "ctrl+p",\n        "command": "-workbench.action.quickOpen"')
    expect(file).toContain('"key": "ctrl+g",\n        "command": "workbench.action.quickOpen"')
    t.mockInput.pressKey("p", { ctrl: true })
    await Bun.sleep(100)
    expect(await shows(t, "fn main")).not.toContain("Go to file")
    t.mockInput.pressKey("g", { ctrl: true })
    await shows(t, "Go to file")
  })

  test("a theme chosen for a workspace whose .vscode/settings.json sets one is written there with VS Code's id", async () => {
    const { t, root } = await setup("long.txt", { size: wide, files: { ".vscode/settings.json": '{\n  "workbench.colorTheme": "Default Dark+"\n}\n' } })
    await shows(t, "line 16")
    expect(bgOf(t, "line 16")).toBe("#1e1e1e")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
    await t.mockInput.typeText("light modern")
    t.mockInput.pressEnter()
    await until(t, () => bgOf(t, "line 16") === "#ffffff", "Light Modern")
    await until(t, () => readFileSync(join(root, ".vscode/settings.json"), "utf8").includes("Light"), "the file written")
    expect(readFileSync(join(root, ".vscode/settings.json"), "utf8")).toBe('{\n  "workbench.colorTheme": "Default Light Modern"\n}\n')
  })

  test("a .vscode/settings.json value VS Code takes but vstui does not is no error", async () => {
    const { t } = await setup("a.rs", { size: wide, files: { ".vscode/settings.json": '{ "editor.lineNumbers": "relative", "editor.tabSize": 2 }' } })
    await shows(t, "fn main")
    await Bun.sleep(200)
    expect(await shows(t, "fn main")).not.toContain("lineNumbers")
  })

  test("a .vscode/settings.json tab size applies", async () => {
    const { t } = await setup("tabs.txt", { files: { "tabs.txt": "\tx\n", ".vscode/settings.json": '{\n  // VS Code\n  "editor.tabSize": 2,\n}\n' } })
    await until(t, (f) => /1 {4}x/.test(f), "x after a tab of 2")
  })
})

describe("extension language features", () => {
  const FAKE = join(import.meta.dir, "fixtures/fake-language-server.ts")
  const settings = JSON.stringify({
    "vstui.languageServers": { rust: { command: [process.execPath, FAKE] } },
    "files.associations": { "*.myrs": "rust" },
  })
  const code = "fn target() {}\nfn main() {  target();  }\n"
  const files = { "b.rs": code, "lib.rs": "// lib\nfn helper() {}\n", "c.myrs": "fn other() {}\n", "d.txt": "plain text\n" }
  const size = { width: 100, height: 20 }
  const statusRow = (f: string) => f.split("\n").at(-2) ?? ""

  /** A Rust helper: hover, completion and definition providers, and a
   * diagnostic collection that warns of each `main`; a command clears it. */
  function helper(dir: string): void {
    writeExtension(dir, {
      name: "helper",
      manifest: {
        activationEvents: ["onLanguage:rust"],
        contributes: { commands: [{ command: "helper.clear", title: "Helper: Clear Warnings" }] },
      },
      main: `const vscode = require("vscode")
const path = require("path")
exports.activate = (context) => {
  const rust = { language: "rust" }
  const words = vscode.languages.createDiagnosticCollection("words")
  const check = (doc) => {
    if (doc.languageId !== "rust") return
    const found = []
    doc.getText().split("\\n").forEach((text, line) => {
      const at = text.indexOf("main")
      if (at >= 0) found.push(new vscode.Diagnostic(new vscode.Range(line, at, line, at + 4), "Helper dislikes main", vscode.DiagnosticSeverity.Warning))
    })
    words.set(doc.uri, found)
  }
  context.subscriptions.push(
    words,
    vscode.languages.registerHoverProvider(rust, { provideHover: (doc) => new vscode.Hover("Helper hover for " + doc.languageId) }),
    vscode.languages.registerCompletionItemProvider(rust, {
      provideCompletionItems: () => [new vscode.CompletionItem("helper_item", vscode.CompletionItemKind.Function)],
    }),
    vscode.languages.registerDefinitionProvider(rust, {
      provideDefinition: () => new vscode.Location(vscode.Uri.file(path.join(vscode.workspace.rootPath, "lib.rs")), new vscode.Position(1, 3)),
    }),
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => check(e.document)),
    vscode.commands.registerCommand("helper.clear", () => words.clear()),
  )
  vscode.workspace.textDocuments.forEach(check)
}`,
    })
  }

  async function start(open = "b.rs", kitty = false): Promise<Env> {
    const e = await setup(open, { files, userSettings: settings, size, kitty, extensions: true, installed: helper })
    await until(e.t, (f) => f.includes("⊗ "), "the problem counts")
    return e
  }

  const hover = (t: TestRendererSetup) => {
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("i", { ctrl: true })
  }

  test("the hover shows the language server's and the extension's content", async () => {
    const { t } = await start()
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("right")
    await until(t, (f) => f.includes("⚠ 1"), "the extension's warning")
    hover(t)
    const frame = await until(t, (f) => f.includes("The target word.") && f.includes("Helper hover for rust"), "both hovers")
    expect(frame.indexOf("The target word.")).toBeLessThan(frame.indexOf("Helper hover for rust"))
  })

  test("completion lists the items of both; Enter inserts the extension's item", async () => {
    const e = await start()
    const { t } = e
    await until(t, (f) => f.includes("⚠ 1"), "the extension running")
    t.mockInput.pressArrow("down")
    t.mockInput.pressKey("END")
    await shows(t, "Ln 2, Col 26")
    t.mockInput.pressKey(" ", { ctrl: true })
    await until(t, (f) => f.includes("target_fn") && f.includes("helper_item"), "both lists")
    await t.mockInput.typeText("hel")
    await until(t, (f) => !f.includes("target_fn"), "the list filtered")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("}helper_item") && statusRow(f).includes("Ln 2, Col 37"), "the item inserted")
  })

  test("F12 goes to the extension's definition", async () => {
    const { t } = await start()
    await until(t, (f) => f.includes("⚠ 1"), "the extension running")
    // The language server knows no definition of `fn`.
    t.mockInput.pressKey("F12")
    const frame = await until(t, (f) => f.includes("fn helper() {}") && statusRow(f).includes("Ln 2, Col 4"), "lib.rs")
    expect(frame).toContain("lib.rs")
  })

  test("the extension's diagnostics are problems until it clears them", async () => {
    const { t } = await start("b.rs", true)
    await shows(t, "⊗ 0 ⚠ 1")
    t.mockInput.pressKey("j", { ctrl: true })
    const frame = await shows(t, "Helper dislikes main")
    expect(frame).toContain("PROBLEMS 1")
    expect(frame).toContain("[Ln 2, Col 4]")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("helper clear")
    await shows(t, "Helper: Clear Warnings")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("⊗ 0 ⚠ 0") && f.includes("No problems have been detected"), "no problems")
  })

  /** Shows the hover until the extension's part is in it. The extension
   * activates on the file's language: a hover asked before that has only
   * the language server's part ("The fn word." at the file's start). */
  async function hoverWithHelper(t: TestRendererSetup): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      hover(t)
      await shows(t, "The fn word.")
      const deadline = Date.now() + 500
      while (Date.now() < deadline) {
        await t.renderOnce()
        if (t.captureCharFrame().includes("Helper hover for rust")) return
        await Bun.sleep(10)
      }
      if (attempt === 20) throw new Error("the extension's hover never showed")
      t.mockInput.pressEscape()
      await until(t, (f) => !f.includes("The fn word."), "the hover closed")
    }
  }

  test("providers are asked by the language files.associations gives, and only for their language", async () => {
    const { t } = await start("c.myrs")
    await hoverWithHelper(t)
    t.mockInput.pressEscape()
    // Escape and Ctrl+P sent together read as Ctrl+Alt+P.
    await until(t, (f) => !f.includes("Helper hover"), "the hover closed")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("d.txt")
    await shows(t, "d.txt")
    t.mockInput.pressEnter()
    await shows(t, "plain text")
    hover(t)
    await Bun.sleep(300)
    for (let i = 0; i < 5; i++) await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("Helper hover")
  })
})

describe("workspace trust for extensions", () => {
  const QUESTION = "Do you trust the authors of the files in this folder?"

  function watcher(dir: string): void {
    writeExtension(dir, {
      name: "watcher",
      manifest: { activationEvents: ["*"] },
      main: `const vscode = require("vscode")
exports.activate = (context) => {
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => vscode.window.showInformationMessage("Granted " + vscode.workspace.isTrusted)))
  vscode.window.showInformationMessage("Trusted " + vscode.workspace.isTrusted)
}`,
    })
  }

  test("isTrusted is false in Restricted Mode and turns true when trust is granted", async () => {
    const { t } = await setup(undefined, { trusted: false, size: { width: 100, height: 20 }, extensions: true, installed: watcher })
    const frame = await shows(t, "Trusted false")
    const at = locate(frame, "Restricted Mode")
    await t.mockMouse.click(at.x + 2, at.y)
    await shows(t, QUESTION)
    t.mockInput.pressEnter()
    await shows(t, "Granted true")
  })

  test("isTrusted is true in a trusted folder", async () => {
    const { t } = await setup(undefined, { size: { width: 100, height: 20 }, extensions: true, installed: watcher })
    await shows(t, "Trusted true")
  })
})

describe("terminal", () => {
  // /bin/sh with a fixed prompt, HOME in a temp folder and no startup file.
  const home = tempDir("vstui-term-home-")
  const userSettings = JSON.stringify({
    "terminal.integrated.shell": "/bin/sh",
    "terminal.integrated.env": { PS1: "$ ", HOME: home, ENV: null },
  })
  const size = { width: 100, height: 30 }
  /** The terminal's rows: the panel's rows under its title. */
  const rows = (frame: string) => {
    const all = frame.split("\n")
    const title = all.findIndex((r) => r.includes("PROBLEMS"))
    if (title < 0) return []
    const x = all[title]!.indexOf("PROBLEMS") - 1
    return all.slice(title + 1, -2).map((r) => r.slice(x).trimEnd())
  }
  /** A terminal row that is exactly `text`, after the trailing blanks. */
  const row = (t: TestRendererSetup, text: string) => until(t, (f) => rows(f).includes(text), JSON.stringify(text))

  function workspaceRow(t: TestRendererSetup, value: string) {
    return until(t, frame => {
      if (!frame.includes("TERMINAL")) return false
      const title = locate(frame, "TERMINAL")
      return frame.split("\n").slice(title.y + 1).some(row => row.slice(title.x - 1).trimEnd() === value)
    }, "workspace shell output " + value)
  }

  test("dragging nested chat and shell dividers previews both axes and saves them on release", async () => {
    const e = await setup(undefined, { home: true, userSettings, size: { width: 182, height: 50 }, kitty: true })
    const { t, root, config } = e
    const first = crypto.randomUUID()
    const second = crypto.randomUUID()
    const shell = crypto.randomUUID()
    const store = new SavedLayouts(join(config, "settings.json"), root)
    const restore = async () => {
      e.wb.destroy()
      await e.wb.dispose()
      e.wb = new Workbench(t.renderer, e.server.client, root, { onQuit: () => {}, extensions: false })
      await e.wb.start()
      return shows(t, ">_  Terminal")
    }
    await shows(t, "What would you like")
    store.saveCurrent({
      tabs: [{ id: first, provider: "claude" }, { id: second, provider: "claude" }, { id: shell, provider: "claude", terminal: true }],
      active: shell, view: "chat", details: false,
      tree: { axis: "row", ratio: 50, first: { tab: first },
        second: { axis: "column", ratio: 50, first: { tab: second }, second: { tab: shell } } },
    })
    await restore()
    t.mockInput.pressEnter()
    const line = "─".repeat(12)
    const origin = locate(await shows(t, "$"), line)
    const x = origin.x - 1
    const y = origin.y + 2
    await t.mockMouse.pressDown(x, y)
    await t.mockMouse.moveTo(x + 16, y)
    await t.renderOnce()
    const during = locate(t.captureCharFrame(), line)
    expect(during.x).toBeGreaterThan(origin.x + 12)
    expect(store.current()?.tree).toMatchObject({ ratio: 50 })
    await t.mockMouse.release(x + 16, y)
    const firstResize = store.current()!
    if ("tab" in firstResize.tree) throw new Error("Missing outer split")
    expect(firstResize.tree.ratio).toBeGreaterThan(50)
    expect(firstResize.tree.second).toMatchObject({ ratio: 50 })
    await t.mockMouse.drag(during.x + 10, during.y, during.x + 10, during.y - 5)
    await t.renderOnce()
    const end = locate(t.captureCharFrame(), line)
    expect(end).toEqual({ x: during.x, y: origin.y - 5 })
    const resized = store.current()!
    expect(resized.active).toBe(shell)
    if ("tab" in resized.tree || "tab" in resized.tree.second) throw new Error("Missing nested split")
    expect(resized.tree.ratio).toBe(firstResize.tree.ratio)
    expect(resized.tree.second.ratio).toBeLessThan(50)
    await t.mockInput.typeText("echo $((31*3))")
    t.mockInput.pressEnter()
    expect(locate(await shows(t, "93"), "93").y).toBeGreaterThan(end.y)
    const reopened = await restore()
    expect(locate(reopened, line)).toEqual(end)
    expect(store.current()).toEqual(resized)
  })

  test("split a terminal below chat and send pasted text only to the focused shell", async () => {
    const { t } = await setup(undefined, { userSettings, home: true, size: { width: 130, height: 42 }, kitty: true })
    await shows(t, "What would you like")
    await t.mockInput.typeText("draft before split")
    const draft = locate(await shows(t, "draft before split"), "draft before split")
    await t.mockMouse.click(draft.x, draft.y, 2)
    await shows(t, "Add Pane Below…")
    await t.mockInput.typeText("Add Pane Below")
    t.mockInput.pressEnter()
    await shows(t, "Terminal")
    await t.mockInput.typeText("Terminal")
    t.mockInput.pressEnter()
    const frame = await shows(t, "$")
    expect(locate(frame, "$").y).toBeGreaterThan(locate(frame, "draft before split").y)
    await t.mockInput.pasteBracketedText("echo $((11*7))")
    t.mockInput.pressEnter()
    expect(await shows(t, "77")).toContain("draft before split")
    await t.mockMouse.click(42, 10)
    await t.mockInput.typeText(" kept")
    expect(await shows(t, "draft before split kept")).toContain("77")
    const shell = locate(frame, "$")
    await t.mockMouse.click(shell.x, shell.y)
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("$") && !f.includes(">_ Terminal") && f.includes("draft before split kept"), "only the original chat")
    await t.mockInput.typeText(" again")
    await shows(t, "draft before split kept again")
  })

  test("a background exit removes only that split, then the last shell returns to chat", async () => {
    const { t, root, config } = await setup(undefined, { userSettings, home: true, size: { width: 240, height: 36 }, kitty: true })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("return here")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    await input.typeText("while test ! -e release; do sleep 0.05; done; exit")
    input.pressEnter()
    input.pressKey("\\", { ctrl: true })
    // Resizing can redraw a prompt. Count ready panes, not prompt characters.
    const readyPanes = (frame: string) => frame.split("\n")
      .find(line => line.includes("while test ! -e release"))
      ?.split("│").filter(pane => pane.includes("$")).length
    await until(t, f => !f.includes("TERMINAL") && readyPanes(f) === 2, "two shell prompts")
    await input.typeText("V=13")
    input.pressEnter()
    input.pressKey("\\", { ctrl: true })
    await until(t, f => readyPanes(f) === 3, "three shell prompts")
    await input.typeText("V=21")
    input.pressEnter()
    await shows(t, "V=21")
    writeFileSync(join(root, "release"), "")
    const store = new SavedLayouts(join(config, "settings.json"), root)
    await until(t, f => !f.includes("release") && store.current()?.tabs.filter(tab => tab.terminal).length === 2, "left split removed")
    await input.typeText("echo result=$((V*3))")
    input.pressEnter()
    expect(locate(await shows(t, "result=63"), "result=63").x).toBeGreaterThan(100)
    await input.typeText("exit")
    input.pressEnter()
    await until(t, f => !f.includes("V=21") && f.includes("V=13"), "one shell left")
    await input.typeText("echo result=$((V*3))")
    input.pressEnter()
    await shows(t, "result=39")
    await input.typeText("exit")
    input.pressEnter()
    await until(t, () => store.current()?.tabs.length === 1, "only the original tab persisted")
    await input.typeText(" now")
    await shows(t, "return here now")
  })

  test("split a running terminal into independent shells and restore empty slots on restart", async () => {
    const e = await setup(undefined, { userSettings, home: true, size, kitty: true })
    const { t, config, root } = e
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("existing draft")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    await input.typeText("V=41; echo $V")
    input.pressEnter()
    await workspaceRow(t, "41")
    await tabAction(t, "Add Pane")
    await shows(t, "Terminal")
    await input.typeText("Terminal")
    input.pressEnter()
    await until(t, f => !f.includes("TERMINAL") && f.split("\n").some(line => line.lastIndexOf("$") > 50), "a new shell on the right")
    await input.typeText("echo $((9*9))")
    input.pressEnter()
    const right = await shows(t, "81")
    expect(locate(right, "81").x).toBeGreaterThan(50)
    await t.mockMouse.click(20, 8)
    await input.typeText("echo $((V+2))")
    input.pressEnter()
    const both = await shows(t, "43")
    expect(locate(both, "43").x).toBeLessThan(50)
    expect(both).toContain("81")
    e.wb.destroy()
    await e.wb.dispose()
    const store = new SavedLayouts(join(config, "settings.json"), root)
    expect(store.current()?.tabs.filter(tab => tab.terminal)).toHaveLength(2)
    e.wb = new Workbench(t.renderer, e.server.client, root, { onQuit: () => {}, extensions: false })
    await e.wb.start()
    const restored = await until(t, f => f.split(">_  Terminal").length === 3, "shell placeholders")
    expect(restored).not.toContain("echo")
    expect(restored).not.toContain("$")
    input.pressEnter()
    const started = await shows(t, "$")
    expect(started.split(">_  Terminal")).toHaveLength(2)
    await input.typeText("exit")
    input.pressEnter()
    await until(t, f => !f.includes("$") && f.split(">_  Terminal").length === 2 &&
      store.current()?.tabs.filter(tab => tab.terminal).length === 1, "restored empty slot preserved")
  })

  test("the tab menu can be canceled, while +, Ctrl+N and the sidebar create chats directly", async () => {
    const { t } = await setup(undefined, { userSettings, home: true, size: { width: 60, height: 18 } })
    await shows(t, "What would you like")
    await t.mockInput.typeText("previous draft")
    const opened = await openTabMenu(t)
    expect(opened).toContain("Add Pane")
    expect(opened).not.toContain("Next Tab")
    t.mockInput.pressEscape()
    const header = await until(t, f => f.includes("previous draft") && !f.includes("Terminal"), "draft after cancel")
    const bar = headerRow(header)
    const tabs = header.split("\n")[bar]!
    await t.mockMouse.click(width(tabs.slice(0, tabs.lastIndexOf("+"))), bar)
    await shows(t, "What would you like")
    t.mockInput.pressKey("\x1b[6;5~")
    await shows(t, "previous draft")
    t.mockInput.pressKey("n", { ctrl: true })
    expect(await shows(t, "What would you like")).not.toContain("Terminal")
    await t.mockInput.typeText("third draft")
    await shows(t, "third draft")
    await t.mockMouse.click(3, 2)
    expect(await shows(t, "What would you like")).not.toContain("Terminal")
  })

  test("the tab menu creates new interactive shells and returns to the draft on toggle or panel close", async () => {
    const { t } = await setup(undefined, { userSettings, home: true, size, kitty: true })
    await shows(t, "What would you like")
    await t.mockInput.typeText("chat draft")
    await tabAction(t, "Terminal")
    const shell = await workspaceRow(t, "$")
    expect(headerRow(shell)).toBeGreaterThanOrEqual(0)
    expect(shell).toContain(">_")
    expect(shell).not.toContain("EXPLORER")
    expect(shell).not.toContain("PROBLEMS")
    await t.mockInput.typeText("echo $((40+2))")
    t.mockInput.pressEnter()
    await workspaceRow(t, "42")
    t.mockInput.pressKey("`", { ctrl: true })
    await until(t, f => f.includes("chat draft") && !f.includes("TERMINAL"), "chat draft restored")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "42")
    await tabAction(t, "Terminal")
    await until(t, f => !f.includes("TERMINAL"), "back to chat from the terminal button")
    await t.mockInput.typeText(" kept")
    await shows(t, "chat draft kept")
    // The shell strip's + makes another shell; the tab menu does not repeat it.
    await tabAction(t, "Terminal")
    const strip = await shows(t, "1: sh")
    const at = locate(strip, "1: sh")
    await t.mockMouse.click(strip.split("\n")[at.y]!.lastIndexOf("+"), at.y)
    const both = await until(t, f => f.includes("1: sh") && f.includes("2: sh"), "two separate shells")
    await t.mockMouse.click(t.renderer.width - 2, locate(both, "TERMINAL").y)
    await until(t, f => !f.includes("TERMINAL") && f.includes("chat draft kept"), "draft after panel close")
    await tabAction(t, "Terminal")
    const again = await shows(t, "2: sh")
    const first = locate(again, "1: sh")
    await t.mockMouse.click(first.x, first.y)
    await workspaceRow(t, "42")
    const chat = locate(again, "New Chat")
    await t.mockMouse.click(chat.x, chat.y)
    await t.mockInput.typeText(" here")
    expect(await shows(t, "chat draft kept here")).toContain("TERMINAL")
  })

  for (const host of [undefined, "box"]) {
    test("restarting the UI and server restores tab groups and dormant shells for " + (host ?? "local"), async () => {
      const remoteConfigDir = host ? tempDir("vstui-client-") : undefined
      const e = await setup(undefined, {
        userSettings, home: true, size: { width: 156, height: 40 },
        remote: host ? { host, path: "" } : undefined, remoteConfigDir,
      })
      const { t, root, config } = e
      const input = t.mockInput
      const reopen = async (target?: string) => {
        e.wb.destroy()
        await e.wb.dispose()
        await e.server.stop()
        e.server = spawnServer(SERVER, root, join(root, "server.log"), { VSTUI_CONFIG_DIR: config, HOME: home })
        const init = await e.server.client.call("initialize", {})
        e.wb = new Workbench(t.renderer, e.server.client, root, {
          onQuit: () => {}, extensions: false, maxConcurrentChats: init.maxConcurrentChats,
          remote: target ? { host: target, path: root } : null, remoteConfigDir,
        })
        await e.wb.start()
      }
      await shows(t, "What would you like")
      await input.typeText("draft alpha")
      input.pressTab()
      await shows(t, "Ctrl+U")
      await input.typeText("Split Chat")
      input.pressEnter()
      await until(t, f => f.includes("draft alpha") && f.includes("What would you like"), "split with second agent")
      await input.typeText("draft beta")
      await shows(t, "draft beta")
      await tabAction(t, "Terminal")
      await workspaceRow(t, "$")
      await input.typeText("export TEST_BEFORE_RESTART=old")
      input.pressEnter()
      const badge = locate(await shows(t, "Agents 2"), "Agents 2")
      await t.mockMouse.click(badge.x, badge.y)
      await shows(t, "Tab 1 · 3")
      input.pressEscape()
      const plus = locate(await until(t, f => !f.includes("Tab 1 · 3") && f.includes("Agents 2"), "header"), "Agents 2")
      const header = t.captureCharFrame().split("\n")[plus.y]!
      await t.mockMouse.click(width(header.slice(0, header.lastIndexOf("+"))), plus.y)
      await until(t, f => f.includes("What would you like") && !f.includes("1: sh"), "new tab")
      await input.typeText("separate draft")
      await shows(t, "separate draft")
      if (host) {
        await reopen("other")
        expect(await shows(t, "What would you like")).not.toContain("separate draft")
        expect(existsSync(join(config, "history"))).toBe(false)
      }
      await reopen(host)
      const clean = await shows(t, "separate draft")
      expect(clean).not.toContain("1: sh")
      input.pressKey("\x1b[6;5~")
      const restored = await shows(t, "1: sh ↵")
      expect(restored).toContain("draft alpha")
      expect(restored).toContain("draft beta")
      expect(restored).not.toContain("TEST_BEFORE_RESTART")
      expect(restored).not.toContain("$ ")
      const shell = locate(restored, "1: sh ↵")
      await t.mockMouse.click(shell.x, shell.y)
      await workspaceRow(t, "$")
      await input.typeText('echo "${TEST_BEFORE_RESTART:-fresh}"')
      input.pressEnter()
      expect(await workspaceRow(t, "fresh")).not.toContain("1: sh ↵")
    })
  }

  test("one top tab switches agents and live shells while a new tab starts without a terminal row", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size: { width: 162, height: 38 }, projectChats })
    const click = async (label: string, anchor = label) => {
      const frame = await shows(t, anchor)
      const { y } = locate(frame, anchor)
      const line = frame.split("\n")[y]!
      const index = line.lastIndexOf(label)
      expect(index).toBeGreaterThanOrEqual(0)
      await t.mockMouse.click(width(line.slice(0, index)), y)
    }
    const initial = await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    const first = sessions.active
    first.customTitle = "Cart"
    expect(initial).not.toContain(">_ Terminal")
    expect(first.shells.current()).toBeUndefined()
    await t.mockInput.typeText("first draft")
    await openTabMenu(t)
    await click("Add Pane")
    await click("Codex")
    await until(t, () => sessions.active !== first, "second agent")
    const second = sessions.active
    expect(second.providerId).toBe("codex")
    expect(second.tab).toBe(first.tab)
    expect(sessions.tabs).toEqual([second])
    second.customTitle = "Tests"
    await t.mockInput.typeText("second draft")
    const grouped = await shows(t, "Agents 2")
    expect(grouped).toContain("first draft")
    expect(grouped.split("\n")[locate(grouped, "Agents 2").y]).not.toContain("Tests")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    await t.mockInput.typeText("V=41; echo $V")
    t.mockInput.pressEnter()
    await workspaceRow(t, "41")
    await click("+", "1: sh")
    await shows(t, "2: sh")
    await click("Agents 2")
    await click("Claude Code · Cart")
    expect(await workspaceRow(t, "$")).toContain("first draft")
    expect(sessions.active).toBe(first)
    expect(first.shells).toBe(second.shells)
    expect(first.shells.list.length).toBe(2)
    await click("Agents 2")
    await click("Terminal · 1: sh")
    await workspaceRow(t, "41")
    await t.mockInput.typeText("echo $((V+1))")
    t.mockInput.pressEnter()
    await workspaceRow(t, "42")
    await click("+", "Agents 2")
    const blank = await until(t, f => sessions.tabs.length === 2 && !f.includes("1: sh"), "independent tab")
    expect(blank).not.toContain(">_ Terminal")
    expect(sessions.active.shells.list).toHaveLength(0)
    t.mockInput.pressKey("\x1b[6;5~")
    expect(await workspaceRow(t, "42")).toContain("first draft")
    expect(sessions.active).toBe(first)
    // Each pane closes from its own title row.
    const panes = await shows(t, "first draft")
    const row = panes.split("\n").findIndex(line => line.includes("Cart") && line.includes("⋯  ×"))
    expect(row).toBeGreaterThan(0)
    const titles = panes.split("\n")[row]!
    await t.mockMouse.click(width(titles.slice(0, titles.indexOf("⋯  ×") + 3)), row)
    await shows(t, "Close this chat and discard its draft?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, f => sessions.active === second && f.includes("second draft") && !f.includes("Agents 2"), "sibling agent selected")
    expect(await workspaceRow(t, "42")).toContain("2: sh")
    await click("1: sh")
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    await until(t, () => second.shells.list.length === 1, "first shell closed")
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    const closed = await until(t, f => !second.shells.current() && !f.includes("TERMINAL"), "last shell closed")
    expect(closed).not.toContain(">_ Terminal")
    expect(closed).toContain("second draft")
  })

  test("the bottom tab strip can close a background shell, fold and restore without changing chat tabs", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size, kitty: true, projectChats })
    await shows(t, "What would you like")
    const chats = projectChats.get(root)!
    const current = chats.active
    await t.mockInput.typeText("my draft")
    await shows(t, "my draft")
    await tabAction(t, "Terminal")
    const click = async (label: string, row = "1: sh") => {
      const frame = await shows(t, row)
      const { y } = locate(frame, row)
      const x = frame.split("\n")[y]!.indexOf(label)
      expect(x).toBeGreaterThan(0)
      await t.mockMouse.click(x, y)
    }
    await workspaceRow(t, "$")
    await click("+")
    await shows(t, "2: sh")
    await t.mockInput.typeText("V=32; echo $V")
    t.mockInput.pressEnter()
    await workspaceRow(t, "32")
    const active = current.shells.current()
    await click("−")
    const collapsed = await shows(t, "▴")
    expect(collapsed).toContain("2: sh")
    expect(collapsed).not.toContain("TERMINAL")
    await click("×")
    await shows(t, "Close tab")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, f => f.includes("▴") && !f.includes("2: sh") && !f.includes("Cancel"), "background shell closed")
    expect(current.shells.current()).toBe(active)
    expect(current.shellsVisible).toBe(false)
    await click("1: sh")
    await workspaceRow(t, "32")
    await t.mockInput.typeText("echo $((V+1))")
    t.mockInput.pressEnter()
    expect(await workspaceRow(t, "33")).toContain("my draft")
    expect(chats.chats).toEqual([current])
  })

  test("the project tree opens a worker inside its parent and each top tab owns its terminal and draft", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size: { width: 156, height: 42 }, projectChats })
    const clickOnRow = async (anchor: string, label: string) => {
      const frame = await shows(t, anchor)
      const { y } = locate(frame, anchor)
      const line = frame.split("\n")[y]!
      const index = line.lastIndexOf(label)
      expect(index).toBeGreaterThanOrEqual(0)
      await t.mockMouse.click(width(line.slice(0, index)), y)
    }
    const start = async (value: string) => {
      await tabAction(t, "Terminal")
      await workspaceRow(t, "$")
      await t.mockInput.typeText("V=" + value + "; echo $V")
      t.mockInput.pressEnter()
      return workspaceRow(t, value)
    }
    await shows(t, "Projects")
    const sessions = projectChats.get(root)!
    const build = sessions.active
    build.customTitle = "Build"
    build.entries.push({ kind: "user", text: "Check the cart", context: null })
    const group = new WorkerGroup()
    const worker = new ChatWorker(1, "Check totals")
    worker.state = "completed"
    worker.report.text = "Worker completed the check"
    group.jobs.push(worker)
    build.addGroup(group)
    await t.mockInput.typeText("build draft")
    expect(await start("31")).toContain("build draft")
    const original = build.shells.current()!
    await clickOnRow("Build", "+")
    await until(t, f => sessions.chats.length === 2 && !f.includes("TERMINAL") && !f.includes(">_ Terminal"), "new chat without terminals")
    const tests = sessions.active
    tests.customTitle = "Tests"
    await t.mockInput.typeText("test draft")
    expect(await start("77")).toContain("test draft")
    expect(tests.shells.current()).not.toBe(original)
    await clickOnRow("Check totals", "Check totals")
    const inspected = await shows(t, "Worker completed the check")
    expect(sessions.active).toBe(build)
    expect(group.selected).toBe(worker)
    expect(sessions.chats).toHaveLength(2)
    expect(inspected).toContain("build draft")
    expect(inspected).not.toContain("test draft")
    expect(build.shells.current()).toBe(original)
    await workspaceRow(t, "31")
    await clickOnRow("Build", "Build")
    await until(t, f => !group.selected && !f.includes("Worker completed the check"), "return to parent chat")
    await clickOnRow("Tests", "Tests")
    expect(await workspaceRow(t, "77")).toContain("test draft")
    await t.mockInput.typeText("!")
    await shows(t, "test draft!")
    t.mockInput.pressKey("\x1b[5;5~")
    expect(await workspaceRow(t, "31")).toContain("build draft")
    expect(sessions.active).toBe(build)
  })

  test("one chat tab manages independent shells and reaches hidden sessions after resizing", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size, kitty: true, projectChats })
    const input = t.mockInput
    const command = async (text: string, expected: string) => {
      await input.typeText(text)
      input.pressEnter()
      await workspaceRow(t, expected)
    }
    const control = async (name: string) => {
      const frame = await shows(t, "TERMINAL")
      const { y } = locate(frame, "TERMINAL")
      const x = frame.split("\n")[y]!.lastIndexOf(name)
      expect(x).toBeGreaterThan(0)
      await t.mockMouse.click(x, y)
    }
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    const original = sessions.active
    await input.typeText("untouched draft")
    const open = locate(await openTabMenu(t), "Terminal")
    await t.mockMouse.click(open.x, open.y)
    await workspaceRow(t, "$")
    await command("V=17; echo $V", "17")
    await control("+")
    await shows(t, "2: sh")
    await command("V=21; echo $V", "21")
    expect(sessions.chats).toEqual([original])
    input.pressTab({ ctrl: true })
    await workspaceRow(t, "17")
    input.pressTab({ ctrl: true, shift: true })
    await workspaceRow(t, "21")
    await control("✎")
    await shows(t, "Rename the terminal")
    input.pressBackspace()
    input.pressBackspace()
    await input.typeText("build")
    input.pressEnter()
    await shows(t, "2: build")
    t.resize(50, 24)
    await until(t, f => f.includes("2: build") && !f.includes("1: sh"), "only the active session fits")
    await control("▾")
    await shows(t, "Create New Terminal")
    await input.typeText("1: sh")
    input.pressEnter()
    await until(t, f => f.includes("1: sh") && !f.includes("2: build"), "the first shell is active")
    await command("echo $((V+10))", "27")
    await control("⊗")
    await shows(t, "Close tab")
    input.pressEnter()
    await until(t, f => f.includes("1: sh") && !f.includes("Close tab"), "cancel keeps the original shell")
    await control("⊗")
    await shows(t, "Close tab")
    input.pressArrow("down")
    input.pressEnter()
    await shows(t, "1: build")
    await command("echo $((V+10))", "31")
    await input.typeText("exit")
    input.pressEnter()
    await until(t, f => f.includes("untouched draft") && !f.includes("TERMINAL"), "return to original draft")
    expect(sessions.active).toBe(original)
    expect(sessions.chats).toHaveLength(1)
  })

  test("each chat keeps its draft, active shell and panel visibility when switching and closing tabs", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size, kitty: true, projectChats })
    const input = t.mockInput
    const click = async (label: string) => {
      const { x, y } = locate(await shows(t, label), label)
      await t.mockMouse.click(x, y)
    }
    const command = async (text: string, expected: string) => {
      await input.typeText(text)
      input.pressEnter()
      return workspaceRow(t, expected)
    }
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    const first = sessions.active
    first.customTitle = "Build"
    await input.typeText("first draft")
    input.pressKey("n", { ctrl: true })
    await until(t, () => sessions.active !== first, "another chat")
    const second = sessions.active
    second.customTitle = "Test"
    await input.typeText("second draft")
    await click("Build")
    await shows(t, "first draft")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    const frame = await command("V=11; echo $V", "11")
    expect(frame).toContain("first draft")
    const { y } = locate(frame, "TERMINAL")
    await t.mockMouse.click(frame.split("\n")[y]!.lastIndexOf("+"), y)
    await shows(t, "2: sh")
    await command("V=12; echo $V", "12")
    await click("1: sh")
    await workspaceRow(t, "11")
    await click("Test")
    expect(await shows(t, "second draft")).not.toContain("TERMINAL")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    expect(await command("V=22; echo $V", "22")).not.toContain("2: sh")
    await tabAction(t, "Terminal")
    await until(t, f => !f.includes("TERMINAL"), "only the second group hidden")
    await click("Build")
    const restored = await workspaceRow(t, "11")
    expect(restored).toContain("2: sh")
    expect(restored).toContain("first draft")
    await input.typeText(" kept")
    await shows(t, "first draft kept")
    await click("1: sh")
    await command("echo $((V+4))", "15")
    input.pressKey("\x1b[6;5~") // Ctrl+PageDown while a shell has focus.
    expect(await shows(t, "second draft")).not.toContain("TERMINAL")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "22")
    await click("Build")
    await workspaceRow(t, "15")
    const close = async () => {
      const frame = await shows(t, "Build")
      const { x, y } = locate(frame, "Build")
      await t.mockMouse.click(frame.split("\n")[y]!.indexOf("×", x), y)
      await shows(t, "Close this tab and its terminals?")
    }
    await close()
    input.pressEnter()
    await until(t, f => f.includes("2: sh") && !f.includes("Cancel"), "cancel keeps both shells")
    await close()
    input.pressArrow("down")
    input.pressEnter()
    await workspaceRow(t, "22")
    expect(first.shells.list).toHaveLength(0)
    expect(sessions.active).toBe(second)
    expect(sessions.chats).toHaveLength(1)
    await click("1: sh")
    await command("echo $((V+1))", "23")
    await input.typeText("exit")
    input.pressEnter()
    await until(t, f => f.includes("second draft") && !f.includes("TERMINAL"), "second shell exited")
    expect(second.shells.list).toHaveLength(0)
  })

  test("a background terminal exit leaves the selected chat's shell and composer interactive", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size, kitty: true, projectChats })
    const input = t.mockInput
    const click = async (text: string) => {
      const { x, y } = locate(await shows(t, text), text)
      await t.mockMouse.click(x, y)
    }
    await shows(t, "What would you like")
    const sessions = projectChats.get(root)!
    const first = sessions.active
    first.customTitle = "Build"
    input.pressKey("n", { ctrl: true })
    await until(t, () => sessions.active !== first, "another chat")
    const second = sessions.active
    second.customTitle = "Watch"
    await input.typeText("typing here")
    await click("Build")
    await until(t, () => sessions.active === first, "Build selected")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    await input.typeText("while [ ! -f end ]; do sleep 0.05; done; exit")
    input.pressEnter()
    await click("Watch")
    await until(t, frame => sessions.active === second && frame.includes("typing here") && !frame.includes("TERMINAL"), "Watch draft without the Build shell")
    await tabAction(t, "Terminal")
    await workspaceRow(t, "$")
    const id = second.shells.current()?.id
    expect(id).toBeDefined()
    writeFileSync(join(root, "end"), "")
    await until(t, () => !first.shells.current(), "background shell exited")
    expect(first.shellsVisible).toBe(false)
    expect(sessions.active).toBe(second)
    expect(second.shells.current()?.id).toBe(id)
    await input.typeText("echo $((16+4))")
    input.pressEnter()
    await workspaceRow(t, "20")
    await click("typing here")
    await input.typeText("x")
    await until(t, () => second.input.text.includes("x"), "composer takes focus")
    expect(await workspaceRow(t, "20")).toContain("1: sh")
  })

  test("ordinary plus keeps an explicit terminal split intact and closing the grouped shell never closes the underlying tab", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, root } = await setup(undefined, { userSettings, home: true, size: { width: 150, height: 40 }, kitty: true, projectChats })
    const input = t.mockInput
    await shows(t, "What would you like")
    await input.typeText("split draft")
    const draft = locate(await shows(t, "split draft"), "split draft")
    await t.mockMouse.click(draft.x, draft.y, 2)
    await shows(t, "Add Pane Below…")
    await input.typeText("Add Pane Below")
    input.pressEnter()
    await shows(t, "Terminal")
    await input.typeText("Terminal")
    input.pressEnter()
    await shows(t, "$")
    await input.typeText("V=127")
    input.pressEnter()
    const before = await shows(t, "V=127")
    expect(locate(before, "V=127").y).toBeGreaterThan(draft.y)
    const tabs = projectChats.get(root)!.chats
    expect(tabs).toHaveLength(2)
    const titleRow = headerRow(before)
    await tabAction(t, "Terminal")
    const group = await workspaceRow(t, "$")
    expect(group).toContain("1: sh")
    expect(group).not.toContain("2: sh")
    expect(group).toContain("split draft")
    expect(group).toContain("V=127")
    expect(tabs).toHaveLength(2)
    const { y } = locate(group, "TERMINAL")
    expect(group.split("\n")[titleRow]).not.toContain("Terminal")
    await t.mockMouse.click(group.split("\n")[y]!.indexOf("×"), y)
    await shows(t, "Close tab")
    input.pressArrow("down")
    input.pressEnter()
    await until(t, f => !f.includes("TERMINAL") && f.includes("split draft") && f.includes("V=127"), "original split restored")
    expect(tabs).toHaveLength(2)
    await input.typeText("echo $((V+9))")
    input.pressEnter()
    await shows(t, "136")
  })

  test("agent workspace + returns to the previous chat when the last shell exits in a compact window", async () => {
    const { t } = await setup(undefined, { userSettings, home: true, size: { width: 60, height: 18 } })
    await shows(t, "What would you like")
    await t.mockInput.typeText("keep this")
    await openTabMenu(t)
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await workspaceRow(t, "$")
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    await until(t, f => !f.includes("TERMINAL") && f.includes("keep this"), "draft after exit")
    await t.mockInput.typeText(" too")
    await shows(t, "keep this too")
  })

  async function palette(t: TestRendererSetup, title: string): Promise<void> {
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText(title)
    await shows(t, title)
    t.mockInput.pressEnter()
  }

  test("Ctrl+` opens a terminal in the panel and typing runs a command", async () => {
    const { t } = await setup(undefined, { userSettings, size, kitty: true })
    t.mockInput.pressKey("`", { ctrl: true })
    await shows(t, "TERMINAL")
    await row(t, "$")
    await t.mockInput.typeText("echo hello")
    t.mockInput.pressEnter()
    await row(t, "hello")
    // Ctrl+` again hides the panel; once more shows the same terminal.
    t.mockInput.pressKey("`", { ctrl: true })
    await until(t, (f) => !f.includes("TERMINAL"), "the panel hidden")
    t.mockInput.pressKey("`", { ctrl: true })
    await row(t, "hello")
  })

  test("a second terminal from the palette; killing one keeps the other", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "View: Toggle Terminal")
    await row(t, "$")
    await t.mockInput.typeText("echo first")
    t.mockInput.pressEnter()
    await row(t, "first")
    await palette(t, "Terminal: Create New Terminal")
    await until(t, (f) => f.includes("1: sh") && f.includes("2: sh"), "two terminals listed")
    expect(t.captureCharFrame()).not.toContain("echo first")
    await palette(t, "Terminal: Kill the Active Terminal Instance")
    await until(t, (f) => !f.includes("2: sh"), "the second terminal gone")
    await row(t, "first")
    await t.mockInput.typeText("echo again")
    t.mockInput.pressEnter()
    await row(t, "again")
  })

  test("exit closes the terminal; the panel says how to open another", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    await shows(t, "Ctrl+Shift+` opens a terminal.")
  })

  test("a task's command runs in a terminal that reports its exit and stays until a key", async () => {
    const { t, wb } = await setup(undefined, { userSettings, size })
    const task = await wb.runInTerminal({ command: ["sh", "-c", "echo task-out; exit 2"], name: "build", focus: true })
    expect(await task.exited).toBe(2)
    await row(t, "task-out")
    await shows(t, "press any key to close it.")
    // Asked again after the exit, the code is still known.
    expect(await wb.terminalExited(task.id)).toBe(2)
    t.mockInput.pressKey("x")
    await shows(t, "Ctrl+Shift+` opens a terminal.")
  })

  test("a user key with when: terminalFocus runs its command in the terminal", async () => {
    // Quick Open is not a command the terminal keeps: only the user's
    // when clause brings its key to it.
    const keybindings = JSON.stringify([{ key: "ctrl+e", command: "workbench.action.quickOpen", when: "terminalFocus" }])
    const { t } = await setup(undefined, { userSettings, keybindings, size })
    await palette(t, "View: Toggle Terminal")
    await row(t, "$")
    t.mockInput.pressKey("e", { ctrl: true })
    await shows(t, "Go to file. Type > for commands")
  })

  test("a task's terminal shows without taking the focus: typing goes to the editor", async () => {
    const { t, wb } = await setup("notes.txt", { userSettings, size })
    const task = await wb.runInTerminal({ command: ["sh", "-c", "echo task-out"], name: "build" })
    expect(await task.exited).toBe(0)
    await shows(t, "press any key to close it.")
    await t.mockInput.typeText("Z")
    await shows(t, "Zhello")
    expect(t.captureCharFrame()).toContain("press any key to close it.")
  })

  test("a task's output comes to onOutput whole and in order, before its exit", async () => {
    const { wb } = await setup(undefined, { userSettings, size })
    let out = ""
    let atExit = ""
    const task = await wb.runInTerminal({ command: ["seq", "1", "5000"], name: "count", onOutput: (data) => void (out += data) })
    expect(await task.exited).toBe(0)
    atExit = out
    // macOS may send the \r of a line end twice; the lines are what count.
    const want = Array.from({ length: 5000 }, (_, i) => `${i + 1}\n`).join("")
    expect(atExit.replaceAll("\r", "")).toBe(want)
  })

  test("reuse replaces a task's ended terminal in place and refuses a running one", async () => {
    const { t, wb } = await setup(undefined, { userSettings, size })
    const other = await wb.runInTerminal({ command: ["sleep", "30"], name: "other" })
    const first = await wb.runInTerminal({ command: ["sh", "-c", "echo first-run"], name: "build", reuse: true })
    expect(await first.exited).toBe(0)
    await until(t, (f) => f.includes("1: other") && f.includes("2: build"), "two terminals")
    const second = await wb.runInTerminal({ command: ["sh", "-c", "echo second-run"], name: "build", reuse: true })
    expect(second.id).not.toBe(first.id)
    expect(await second.exited).toBe(0)
    const frame = await row(t, "second-run")
    expect(frame).not.toContain("first-run")
    expect(frame).not.toContain("3: build")
    expect(frame).toContain("2: build")
    const running = await wb.runInTerminal({ command: ["sleep", "30"], name: "watch", reuse: true })
    const again = await wb.runInTerminal({ command: ["sleep", "30"], name: "watch", reuse: true }).catch((e: Error) => e.message)
    expect(again).toBe("Task watch is already running")
    await wb.killTerminal(running.id)
    await wb.killTerminal(other.id)
  })

  test("killTerminal ends a terminal that is not the active one", async () => {
    const { t, wb } = await setup(undefined, { userSettings, size })
    const first = await wb.runInTerminal({ command: ["sleep", "30"], name: "first" })
    const second = await wb.runInTerminal({ command: ["sh", "-c", "echo second-out; sleep 30"], name: "second" })
    await row(t, "second-out")
    await wb.killTerminal(first.id)
    expect(await first.exited).toBeNull()
    await until(t, (f) => !f.includes("1: first"), "the list gone")
    expect(rows(t.captureCharFrame())).toContain("second-out")
    await wb.killTerminal(second.id)
    expect(await second.exited).toBeNull()
  })

  test("silent and never keep the panel closed until revealTerminal", async () => {
    const { t, wb } = await setup(undefined, { userSettings, size })
    const task = await wb.runInTerminal({ command: ["sh", "-c", "echo hidden-out"], name: "quiet", reveal: "silent" })
    expect(await task.exited).toBe(0)
    await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("TERMINAL")
    wb.revealTerminal(task.id, false)
    await row(t, "hidden-out")
  })

  test("a task that cannot start leaves no panel open", async () => {
    const { t, wb } = await setup(undefined, { userSettings, size })
    const error = await wb.runInTerminal({ command: ["no-such-program-vstui"], name: "bad" }).catch((e: Error) => e.message)
    expect(error).toBe("no-such-program-vstui was not found.")
    await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("TERMINAL")
  })

  test("exited settles with no code when the connection to the server closes", async () => {
    const { wb, server } = await setup(undefined, { userSettings, size })
    const task = await wb.runInTerminal({ command: ["sleep", "3"], name: "slow" })
    server.client.close(new Error("gone"))
    expect(await task.exited).toBeNull()
  })

  test("exited settles with no code when the window goes away", async () => {
    const { wb } = await setup(undefined, { userSettings, size })
    const task = await wb.runInTerminal({ command: ["sleep", "3"], name: "slow" })
    wb.destroy()
    expect(await task.exited).toBeNull()
  })

  test("sendSequence sends its text to the terminal", async () => {
    const keybindings = JSON.stringify([
      { key: "ctrl+e", command: "workbench.action.terminal.sendSequence", args: { text: "echo sent\r" }, when: "terminalFocus" },
    ])
    const { t } = await setup(undefined, { userSettings, keybindings, size })
    await palette(t, "View: Toggle Terminal")
    await row(t, "$")
    t.mockInput.pressKey("e", { ctrl: true })
    await row(t, "sent")
  })

  test("after the last terminal exits, keys work as before", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await t.mockInput.typeText("exit")
    t.mockInput.pressEnter()
    await shows(t, "Ctrl+Shift+` opens a terminal.")
    t.mockInput.pressKey("p", { ctrl: true })
    await shows(t, "Go to file. Type > for commands")
  })

  test("after killing the last terminal, keys work as before", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await palette(t, "Terminal: Kill the Active Terminal Instance")
    await shows(t, "Ctrl+Shift+` opens a terminal.")
    t.mockInput.pressKey("p", { ctrl: true })
    await shows(t, "Go to file. Type > for commands")
  })

  test("a workspace terminal copies selected output and pastes only to the focused shell", async () => {
    const projectChats: WorkbenchOptions["projectChats"] = new Map()
    const { t, copied, root } = await setup(undefined, { userSettings, home: true, kitty: true, projectChats,
      size: { width: 140, height: 38 }, readClipboard: async images => {
        expect(images).toBe(false)
        return "echo $((20+21))"
      },
    })
    t.mockInput.pressKey("`", { ctrl: true })
    await workspaceRow(t, "$")
    t.mockInput.pressKey("\x1b[118;9u")
    t.mockInput.pressEnter()
    const frame = await workspaceRow(t, "41")
    const p = locate(frame, "41")
    await t.mockMouse.drag(p.x, p.y, p.x + 1, p.y)
    t.mockInput.pressKey("\x1b[99;9u") // Cmd+C
    await until(t, () => copied.length === 1, "copy workspace output")
    expect(copied).toEqual(["41"])
    await t.mockMouse.drag(p.x, p.y, p.x + 1, p.y)
    t.mockInput.pressKey("c", { ctrl: true, shift: true })
    await until(t, () => copied.length === 2, "copy twice")
    expect(copied).toEqual(["41", "41"])
    await t.mockInput.typeText("echo interrupted")
    t.mockInput.pressKey("c", { ctrl: true })
    await t.mockInput.typeText("echo $((7*13))")
    t.mockInput.pressEnter()
    await workspaceRow(t, "91")
    expect(copied).toHaveLength(2)
    expect(projectChats.get(root)!.active.input.text).toBe("")
  })

  test("the editor terminal pastes, copies and does not send a copy key to the shell", async () => {
    const { t, copied } = await setup(undefined, { userSettings, size, kitty: true, readClipboard: async () => "echo $((31*4))" })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    t.mockInput.pressKey("v", { ctrl: true, shift: true })
    t.mockInput.pressEnter()
    const p = locate(await row(t, "124"), "124")
    await t.mockMouse.drag(p.x, p.y, p.x + 2, p.y)
    t.mockInput.pressKey("c", { ctrl: true })
    await until(t, () => copied.length === 1, "copy editor terminal")
    expect(copied).toEqual(["124"])
  })

  test("a paste runs in the terminal", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await t.mockInput.pasteBracketedText("echo pasted\n")
    await row(t, "pasted")
  })

  test("the panel switches between PROBLEMS and TERMINAL", async () => {
    const { t } = await setup(undefined, { userSettings, size, kitty: true })
    t.mockInput.pressKey("`", { ctrl: true })
    await row(t, "$")
    t.mockInput.pressKey("m", { ctrl: true, shift: true })
    await shows(t, "No problems have been detected")
    t.mockInput.pressKey("`", { ctrl: true })
    await row(t, "$")
    expect(t.captureCharFrame()).not.toContain("No problems have been detected")
  })

  test("the mouse wheel scrolls back through the output", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await t.mockInput.typeText("i=1; while [ $i -le 30 ]; do echo line$i; i=$((i+1)); done")
    t.mockInput.pressEnter()
    await row(t, "line30")
    expect(rows(t.captureCharFrame())).not.toContain("line20")
    const at = locate(t.captureCharFrame(), "line30")
    await t.mockMouse.scroll(at.x, at.y, "up")
    await t.mockMouse.scroll(at.x, at.y, "up")
    await row(t, "line20")
    // Typing shows the live screen again.
    await t.mockInput.typeText("x")
    await until(t, (f) => !rows(f).includes("line20") && rows(f).includes("line30"), "the live screen")
  })

  test("Terminal: Rename names the terminal in the list", async () => {
    const { t } = await setup(undefined, { userSettings, size })
    await palette(t, "Terminal: Create New Terminal")
    await row(t, "$")
    await palette(t, "Terminal: Create New Terminal")
    await shows(t, "2: sh")
    await palette(t, "Terminal: Rename")
    await shows(t, "Rename the terminal")
    for (let i = 0; i < 2; i++) t.mockInput.pressBackspace()
    await t.mockInput.typeText("build")
    t.mockInput.pressEnter()
    await shows(t, "2: build")
  })
})

describe("debugging", () => {
  const FAKE_DAP = join(import.meta.dir, "fake-dap.ts")
  const tall = { width: 110, height: 30 }
  const MAIN = "int main() {\n  int count = 0;\n  count++;\n  return count;\n}\n"
  const launch = (configs: object[], inputs: object[] = []) => JSON.stringify({ version: "0.2.0", configurations: configs, inputs })
  const fake = { name: "Fake", type: "fake", request: "launch", program: "${workspaceFolder}/main.c" }
  const settings = JSON.stringify({ "vstui.debugAdapters": { fake: { command: [process.execPath, FAKE_DAP] } } })
  const files = (configs: object[] = [fake], inputs: object[] = []) => ({ "main.c": MAIN, ".vscode/launch.json": launch(configs, inputs) })
  /** The row of the screen that shows `text`. */
  const row = (frame: string, text: string) => frame.split("\n").find((r) => r.includes(text)) ?? ""
  /** The status bar shows the session's name while debugging. */
  const debugging = (frame: string) => frame.trimEnd().split("\n").at(-1)!.includes("▷ Fake")

  test("F9 sets a breakpoint, F5 stops there, F10 steps, the console evaluates, Shift+F5 stops", async () => {
    const { t } = await setup("main.c", { size: tall, files: files(), userSettings: settings, kitty: true })
    await shows(t, "int count = 0;")
    t.mockInput.pressArrow("down")
    t.mockInput.pressKey("F9")
    await until(t, (f) => row(f, "int count = 0;").includes("●"), "a breakpoint dot at line 2")

    t.mockInput.pressKey("F5")
    let frame = await shows(t, "PAUSED ON BREAKPO")
    expect(frame).toContain("RUN AND DEBUG")
    frame = await shows(t, "count: 20")
    expect(row(frame, "int count = 0;")).toContain("→")
    expect(debugging(frame)).toBe(true)
    await shows(t, "started main.c")

    t.mockInput.pressKey("F10")
    frame = await shows(t, "count: 30")
    expect(frame).toContain("PAUSED ON STEP")
    expect(row(frame, "count++;")).toContain("→")
    expect(row(frame, "int count = 0;")).not.toContain("→")

    t.mockInput.pressKey("y", { ctrl: true, shift: true })
    await t.mockInput.typeText("count")
    t.mockInput.pressEnter()
    await shows(t, "count=3")

    t.mockInput.pressKey("F5", { shift: true })
    await until(t, (f) => !debugging(f) && !f.includes("PAUSED"), "the session ended")
    // The breakpoint stays for the next session.
    expect(row(t.captureCharFrame(), "int count = 0;")).toContain("●")
  })

  test("an expression the adapter never answers blocks neither the console nor Shift+F5", async () => {
    const { t } = await setup("main.c", { size: tall, files: files(), userSettings: settings, kitty: true })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "PAUSED ON BREAKPO")
    t.mockInput.pressKey("y", { ctrl: true, shift: true })
    await t.mockInput.typeText("hang")
    t.mockInput.pressEnter()
    await shows(t, "> hang")
    await t.mockInput.typeText("count")
    t.mockInput.pressEnter()
    await shows(t, "count=1")
    t.mockInput.pressKey("F5", { shift: true })
    await until(t, (f) => !debugging(f) && !f.includes("PAUSED"), "the session ended")
  })

  test("Continue runs to the end; the program's output and exit code show", async () => {
    const { t } = await setup("main.c", { size: tall, files: files(), userSettings: settings, kitty: true })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    const frame = await shows(t, "PAUSED ON BREAKPO")
    // The toolbar over the tab row: its first button is Continue.
    const toolbar = locate(frame, "⋮")
    await t.mockMouse.click(toolbar.x + 2, toolbar.y)
    await shows(t, "Fake ended with exit code 0.")
    await shows(t, "done")
    await until(t, (f) => !debugging(f), "the session ended")
  })

  test("a click in the gutter toggles a breakpoint", async () => {
    const { t } = await setup("main.c", { size: tall, files: files(), userSettings: settings })
    const frame = await shows(t, "count++;")
    const at = locate(frame, "count++;")
    await t.mockMouse.click(ACTIVITY_WIDTH + 28, at.y)
    await until(t, (f) => row(f, "count++;").includes("●"), "a breakpoint dot")
    await t.mockMouse.click(ACTIVITY_WIDTH + 28, at.y)
    await until(t, (f) => !row(f, "count++;").includes("●"), "no breakpoint dot")
  })

  test("an input is asked for before the session starts", async () => {
    const configs = [{ ...fake, args: ["${input:level}"] }]
    const inputs = [{ id: "level", type: "pickString", description: "Pick a level", options: ["low", "high"] }]
    const { t } = await setup("main.c", { size: tall, files: files(configs, inputs), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "Pick a level")
    t.mockInput.pressEnter()
    await shows(t, "PAUSED ON BREAKPO")
  })

  test("an untrusted folder asks for trust first, then starts", async () => {
    // A text file: no language server asks for trust first.
    const { t } = await setup("notes.txt", { size: tall, files: files(), userSettings: settings, trusted: false })
    await shows(t, "Restricted Mode")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "Do you trust the authors")
    t.mockInput.pressEnter()
    await shows(t, "PAUSED ON BREAKPO")
  })

  /** The files with tasks.json's `tasks`, and a configuration with these fields. */
  const withTasks = (tasks: object[], fields: object = { preLaunchTask: "build" }) => ({
    ...files([{ ...fake, ...fields }]),
    ".vscode/tasks.json": JSON.stringify({ version: "2.0.0", tasks }),
  })
  /** A build that finds one $tsc error in main.c and exits 2. */
  const failing = { label: "build", type: "shell", command: "printf 'main.c(2,7): error TS1: Bad count.\\n'; exit 2", problemMatcher: "$tsc" }
  const settingsWith = (more: object) => JSON.stringify({ ...JSON.parse(settings), ...more })
  /** The F5 picker's question after a failed preLaunchTask. */
  const FAILED = "Error exists after running preLaunchTask 'build'."

  test("a preLaunchTask runs first: once the folder is trusted, with one trust question", async () => {
    const ok = { label: "build", type: "shell", command: "echo built > built.txt" }
    const { t, root } = await setup("notes.txt", { size: tall, files: withTasks([ok]), userSettings: settings, trusted: false })
    await shows(t, "Restricted Mode")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "Do you trust the authors")
    t.mockInput.pressEnter()
    await shows(t, "PAUSED ON BREAKPO")
    expect(readFileSync(join(root, "built.txt"), "utf8")).toBe("built\n")
    expect(t.captureCharFrame()).not.toContain("Tasks are disabled in Restricted Mode")
  })

  test("a preLaunchTask that fails asks: Debug Anyway launches", async () => {
    const { t } = await setup("main.c", { size: tall, files: withTasks([failing]), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    const frame = await shows(t, FAILED)
    expect(frame).toContain("Show Errors")
    expect(frame).toContain("Abort")
    expect(debugging(frame)).toBe(false)
    t.mockInput.pressEnter()
    await shows(t, "PAUSED ON BREAKPO")
  })

  test("a preLaunchTask that fails: Show Errors shows PROBLEMS, Abort does not launch", async () => {
    const { t } = await setup("main.c", { size: tall, files: withTasks([failing]), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F5")
    await shows(t, FAILED)
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Bad count.")
    await until(t, (f) => !f.includes(FAILED), "the question closed")
    t.mockInput.pressKey("F5")
    await shows(t, FAILED)
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(FAILED), "the question closed")
    await Bun.sleep(500)
    expect(debugging(t.captureCharFrame())).toBe(false)
  })

  test('debug.onTaskErrors "abort": a failed preLaunchTask stops the launch without a question', async () => {
    const userSettings = settingsWith({ "debug.onTaskErrors": "abort" })
    const { t } = await setup("main.c", { size: tall, files: withTasks([failing]), userSettings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F5")
    await shows(t, "Task build finished with exit code 2.")
    await Bun.sleep(500)
    const frame = t.captureCharFrame()
    expect(frame).not.toContain(FAILED)
    expect(debugging(frame)).toBe(false)
  })

  test("a preLaunchTask that does not exist: VS Code's message; Debug Anyway launches", async () => {
    const { t } = await setup("main.c", { size: tall, files: files([{ ...fake, preLaunchTask: "nope" }]), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    const frame = await shows(t, "Could not find the task 'nope'.")
    expect(frame).toContain("Configure Task")
    expect(frame).toContain("Cancel")
    t.mockInput.pressEnter()
    await shows(t, "PAUSED ON BREAKPO")
  })

  test("a watcher preLaunchTask: launch when it is ready, keys work meanwhile; the next F5 launches at once", async () => {
    const watcher = {
      label: "build",
      type: "shell",
      isBackground: true,
      problemMatcher: "$tsc-watch",
      command: "echo '12:00:00 - Starting compilation in watch mode...'; sleep 3; echo '12:00:03 - Found 0 errors. Watching for file changes.'; sleep 300",
    }
    const { t } = await setup("main.c", { size: tall, files: withTasks([watcher]), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    const first = Date.now()
    t.mockInput.pressKey("F5")
    await shows(t, "Starting compilation in watch mode")
    // The input queue works while the task runs: Ctrl+B hides the sidebar.
    expect(t.captureCharFrame()).toContain("EXPLORER")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
    expect(debugging(t.captureCharFrame())).toBe(false)
    await shows(t, "PAUSED ON BREAKPO")
    // Not before the watcher said its run ended, 3 s after it started.
    expect(Date.now() - first).toBeGreaterThanOrEqual(2900)
    t.mockInput.pressKey("F5", { shift: true })
    await until(t, (f) => !debugging(f) && !f.includes("PAUSED"), "the session ended")
    // The watcher still runs and is ready: no wait, no second watcher.
    const again = Date.now()
    t.mockInput.pressKey("F5")
    await shows(t, "PAUSED ON BREAKPO")
    // Waiting for a watcher's run would take 3 s.
    expect(Date.now() - again).toBeLessThan(2500)
    expect(t.captureCharFrame()).not.toContain("already active")
  })

  /** The lines of a file of the workspace; none when it does not exist. */
  const lines = (root: string, name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim().split("\n") : [])
  const step = (label: string, wait = "") => ({ label, type: "shell", command: `${wait}echo ${label} >> order.txt` })
  const sessionTasks = { preLaunchTask: "preLaunch", postDebugTask: "postDebug", preRestartTask: "preRestart", postRestartTask: "postRestart" }

  test("postDebugTask runs after the session ends; Restart runs VS Code's tasks in order, then restarts", async () => {
    const tasks = [step("preLaunch"), step("postDebug"), step("preRestart"), step("postRestart")]
    const fields = { ...sessionTasks, launchLog: "${workspaceFolder}/launches.txt" }
    const { t, root } = await setup("main.c", { size: tall, files: withTasks(tasks, fields), userSettings: settings })
    const order = () => lines(root, "order.txt")
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "PAUSED ON BREAKPO")
    expect(order()).toEqual(["preLaunch"])
    // Restart as VS Code's restartSession: each task after the last one ended.
    t.mockInput.pressKey("F5", { ctrl: true, shift: true })
    const restarted = ["preLaunch", "preRestart", "postDebug", "preLaunch", "postRestart"]
    await until(t, () => order().length === restarted.length, "the restart tasks")
    expect(order()).toEqual(restarted)
    // The session runs on while the tasks run: the restart comes after them.
    await until(t, () => lines(root, "launches.txt").length === 2, "the second launch")
    await until(t, (f) => debugging(f) && f.includes("PAUSED ON BREAKPO"), "the restarted session paused")
    t.mockInput.pressKey("F5", { shift: true })
    await until(t, (f) => !debugging(f) && !f.includes("PAUSED"), "the session ended")
    await until(t, () => order().length === restarted.length + 1, "the postDebugTask")
    expect(order()).toEqual([...restarted, "postDebug"])
  })

  test("Stop while Restart's tasks run ends the session, and it does not restart", async () => {
    // preRestart takes a while: Stop comes while it runs.
    const tasks = [step("preLaunch"), step("postDebug"), step("preRestart", "sleep 1; "), step("postRestart")]
    const fields = { ...sessionTasks, launchLog: "${workspaceFolder}/launches.txt" }
    const { t, root } = await setup("main.c", { size: tall, files: withTasks(tasks, fields), userSettings: settings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F9")
    t.mockInput.pressKey("F5")
    await shows(t, "PAUSED ON BREAKPO")
    t.mockInput.pressKey("F5", { ctrl: true, shift: true })
    t.mockInput.pressKey("F5", { shift: true })
    await until(t, (f) => !debugging(f) && !f.includes("PAUSED"), "the session ended")
    // The restart's tasks still run to their end; the restart does not come.
    await until(t, () => lines(root, "order.txt").includes("postRestart"), "the restart's last task")
    await Bun.sleep(1000)
    expect(lines(root, "launches.txt")).toEqual(["launch"])
    await t.renderOnce()
    const frame = t.captureCharFrame()
    expect(debugging(frame)).toBe(false)
    // Nor is a restart asked of the ended session.
    expect(frame).not.toContain("There is no debug session.")
  })

  test("without launch.json, F5 makes one with examples", async () => {
    const { t, root } = await setup("main.c", { size: tall, files: { "main.c": MAIN } })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F5")
    await shows(t, "Created launch.json")
    await shows(t, '"configurations"')
    expect(existsSync(join(root, ".vscode/launch.json"))).toBe(true)
  })

  test("a missing adapter says what to install", async () => {
    const configs = [{ name: "Py", type: "python", request: "launch", program: "${file}" }]
    const userSettings = JSON.stringify({ "vstui.debugAdapters": { python: { command: ["no-such-adapter-xyz"] } } })
    const { t } = await setup("main.c", { size: tall, files: files(configs), userSettings })
    await shows(t, "int count = 0;")
    t.mockInput.pressKey("F5")
    await shows(t, "The debug adapter no-such-adapter-xyz was not found")
  })
})

describe("tasks", () => {
  const size = { width: 110, height: 24 }
  const tasksJson = JSON.stringify({
    version: "2.0.0",
    tasks: [
      { label: "lint", type: "shell", command: "eslint ." },
      { label: "build", type: "shell", command: "tsc", args: ["-p", "."], group: { kind: "build", isDefault: true }, problemMatcher: "$tsc" },
    ],
  })

  /** A terminal that prints `output` for each program and ends it with `code`. */
  function fakeTerminal(output: string, code: number, started: TaskTerminalSpec[]): TaskTerminal {
    return async (spec) => {
      started.push(spec)
      const exited = (async () => {
        await Bun.sleep(1)
        spec.onOutput?.(output)
        return code
      })()
      return { id: started.length, exited }
    }
  }

  test("Ctrl+Shift+B runs the default build task; $tsc problems show in PROBLEMS and the editor", async () => {
    const started: TaskTerminalSpec[] = []
    const output = "src/a.ts(1,5): error TS2322: Type 'string' is not assignable to type 'number'.\r\nFound 1 error.\r\n"
    const files = { ".vscode/tasks.json": tasksJson, "src/a.ts": "let x: number = 'a'\n" }
    const { t, root } = await setup("src/a.ts", { files, size, kitty: true, taskTerminal: fakeTerminal(output, 2, started) })
    await shows(t, "let x: number")
    t.mockInput.pressKey("b", { ctrl: true, shift: true })
    await shows(t, "Task build finished with exit code 2.")
    expect(started.map((s) => s.name)).toEqual(["Task - build"])
    expect(started[0]!.command.at(-1)).toBe("tsc -p .")
    expect(started[0]!.cwd).toBe(root)
    t.mockInput.pressKey("m", { ctrl: true, shift: true })
    const frame = await shows(t, "Type 'string' is not assignable to type 'number'.")
    expect(frame).toContain("a.ts")
  })

  test("a task runs in the panel's terminal; its output, through the terminal, gives problems; keybindings.json can move the build key", async () => {
    const tasks = JSON.stringify({
      version: "2.0.0",
      tasks: [
        {
          label: "check",
          type: "shell",
          command: "printf 'src/a.ts(1,5): error TS2322: Not a number.\\n'; exit 2",
          group: { kind: "build", isDefault: true },
          problemMatcher: "$tsc",
        },
      ],
    })
    const files = { ".vscode/tasks.json": tasks, "src/a.ts": "let x: number = 'a'\n" }
    // keybindings.json: F9 runs the build task, Ctrl+Shift+B no longer.
    const keybindings = JSON.stringify([
      { key: "f9", command: "workbench.action.tasks.build" },
      { key: "ctrl+shift+b", command: "-workbench.action.tasks.build" },
    ])
    const { t } = await setup("src/a.ts", { files, size, kitty: true, keybindings })
    await shows(t, "let x: number")
    t.mockInput.pressKey("b", { ctrl: true, shift: true })
    await Bun.sleep(500)
    expect(t.captureCharFrame()).not.toContain("Task check")
    t.mockInput.pressKey("F9")
    await shows(t, "Task check finished with exit code 2.")
    // The panel's terminal shows the program's output.
    let frame = await shows(t, "error TS2322: Not a number.")
    expect(frame).toContain("TERMINAL")
    t.mockInput.pressKey("m", { ctrl: true, shift: true })
    frame = await shows(t, "Not a number.")
    expect(frame).toContain("a.ts")
  })

  test("Terminate Task ends a task in the real terminal; it runs again; Restart Running Task runs it anew", async () => {
    const tasks = JSON.stringify({ version: "2.0.0", tasks: [{ label: "slow", type: "shell", command: "echo started-$$; sleep 300" }] })
    const { t } = await setup(undefined, { files: { ".vscode/tasks.json": tasks }, size, kitty: true })
    const palette = async (title: string) => {
      t.mockInput.pressKey("F1")
      await shows(t, ">")
      await t.mockInput.typeText(title)
      await shows(t, title)
      t.mockInput.pressEnter()
    }
    const runSlow = async () => {
      await palette("Tasks: Run Task")
      await shows(t, "Select the task to run")
      await t.mockInput.typeText("slow")
      t.mockInput.pressEnter()
    }
    // Each run prints its own process id.
    const pid = (f: string) => /started-(\d+)/.exec(f)?.[1]
    // Listed with no task running, as VS Code: they say there is none.
    await palette("Tasks: Show Running Tasks")
    await shows(t, "There are no running tasks.")
    await palette("Tasks: Restart Running Task")
    await until(t, (f) => f.includes("There are no running tasks.") && !f.includes(">Tasks: Restart Running Task"), "no task to restart")
    await runSlow()
    const first = pid(await until(t, (f) => pid(f) !== undefined, "the first run"))
    await palette("Tasks: Terminate Task")
    await shows(t, 'The task "slow" was terminated.')
    // It is no longer active: it runs again.
    await runSlow()
    const second = pid(await until(t, (f) => pid(f) !== undefined && pid(f) !== first, "the second run"))
    expect(t.captureCharFrame()).not.toContain("already active")
    await palette("Tasks: Restart Running Task")
    await until(t, (f) => pid(f) !== undefined && pid(f) !== second, "the restarted run")
    await palette("Tasks: Terminate Task")
    await shows(t, 'The task "slow" was terminated.')
  })

  test("runTaskByLabel (preLaunchTask): a running watcher counts; a running task counts when it ends", async () => {
    const tasks = JSON.stringify({
      version: "2.0.0",
      tasks: [
        { label: "watch", type: "shell", command: "sleep 300", isBackground: true },
        { label: "build", type: "shell", command: "sleep 2" },
      ],
    })
    const { t, wb } = await setup(undefined, { files: { ".vscode/tasks.json": tasks }, size, kitty: true })
    await shows(t, "EXPLORER")
    // The first run starts the watcher; asked again while it runs, it counts.
    expect(await wb.runTaskByLabel("watch")).toBe(true)
    expect(await wb.runTaskByLabel("watch")).toBe(true)
    const build = wb.runTaskByLabel("build")
    await Bun.sleep(500)
    expect(await wb.runTaskByLabel("build")).toBe(true)
    expect(await build).toBe(true)
    await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("already active")
  })

  test("Run Task lists the tasks; the picked one runs; Rerun Last Task runs it again", async () => {
    const started: TaskTerminalSpec[] = []
    const { t } = await setup(undefined, { files: { ".vscode/tasks.json": tasksJson }, size, taskTerminal: fakeTerminal("", 0, started) })
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText("Tasks: Run Task")
    await shows(t, "Tasks: Run Task")
    t.mockInput.pressEnter()
    await shows(t, "Select the task to run")
    await t.mockInput.typeText("lint")
    t.mockInput.pressEnter()
    await shows(t, "Task lint finished with exit code 0.")
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText("Tasks: Rerun Last Task")
    await shows(t, "Tasks: Rerun Last Task")
    t.mockInput.pressEnter()
    await until(t, () => started.length === 2, "the second run")
    expect(started.map((s) => s.name)).toEqual(["Task - lint", "Task - lint"])
  })

  test("in Restricted Mode a task runs only once the folder is trusted", async () => {
    const started: TaskTerminalSpec[] = []
    const userSettings = JSON.stringify({ "security.workspace.trust.enabled": true })
    const files = { ".vscode/tasks.json": tasksJson }
    const { t, config, root } = await setup(undefined, { files, size, kitty: true, trusted: false, userSettings, taskTerminal: fakeTerminal("", 0, started) })
    // The trust question comes first; Escape leaves the folder untrusted.
    t.mockInput.pressEscape()
    t.mockInput.pressKey("b", { ctrl: true, shift: true })
    await shows(t, "Tasks are disabled in Restricted Mode.")
    expect(started).toEqual([])
    // Manage Workspace Trust, then yes: the task the person asked for runs.
    t.mockInput.pressEnter()
    await shows(t, "Do you trust the authors")
    t.mockInput.pressEnter()
    await until(t, () => started.length === 1, "the task running")
    expect(started[0]?.name).toBe("Task - build")
    expect(JSON.parse(readFileSync(join(config, "trusted-folders.json"), "utf8")).folders).toEqual([root])
  })
})

describe("snippets", () => {
  const size = { width: 100, height: 20 }
  const snippets = JSON.stringify({ Log: { prefix: "log", body: "console.log(${1:msg}, ${2:value});$0", description: "Log to the console" } })

  test("a user snippet: Tab inserts it, then moves from tab stop to tab stop", async () => {
    const { t, config } = await setup("app.js", { files: { "app.js": "\n" }, size, kitty: true })
    mkdirSync(join(config, "snippets"))
    writeFileSync(join(config, "snippets/javascript.json"), snippets)
    await shows(t, "JavaScript")
    await t.mockInput.typeText("log")
    t.mockInput.pressKey(" ", { ctrl: true })
    await shows(t, "Log to the console")
    t.mockInput.pressTab()
    await shows(t, "console.log(msg, value);")
    await t.mockInput.typeText("hello")
    await shows(t, "console.log(hello, value);")
    t.mockInput.pressTab()
    await t.mockInput.typeText("42")
    await shows(t, "console.log(hello, 42);")
    // The last Tab goes to the end and leaves snippet mode.
    t.mockInput.pressTab()
    await t.mockInput.typeText("!")
    await shows(t, "console.log(hello, 42);!")
  })

  test("typing a snippet's prefix lists it, from the first word on, and after a word that matches nothing", async () => {
    const { t, config } = await setup("a.ts", { files: { "a.ts": "\n" }, size, kitty: true })
    mkdirSync(join(config, "snippets"))
    writeFileSync(join(config, "snippets/typescript.json"), JSON.stringify({ Fx: { prefix: "fnx", body: "function ${1:name}() {}", description: "Function X" } }))
    await shows(t, "TypeScript")
    await t.mockInput.typeText("fnx")
    await shows(t, "Function X")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("Function X"), "the list closed")
    await t.mockInput.typeText(" qqq")
    await Bun.sleep(300)
    await t.mockInput.typeText(" fnx")
    await shows(t, "Function X")
  })

  test("keybindings.json can move tab completion off Tab", async () => {
    const userSettings = JSON.stringify({ "security.workspace.trust.enabled": false, "editor.tabCompletion": "on" })
    const keybindings = JSON.stringify([
      { key: "f8", command: "insertBestCompletion" },
      { key: "tab", command: "-insertBestCompletion" },
    ])
    const { t, config } = await setup("app.js", { files: { "app.js": "\n" }, size, kitty: true, userSettings, keybindings })
    mkdirSync(join(config, "snippets"))
    writeFileSync(join(config, "snippets/all.code-snippets"), JSON.stringify({ Hi: { prefix: "hi", body: "hello(${1:who})" } }))
    await shows(t, "JavaScript")
    // The completion list shows the snippet; Escape closes it.
    const typeHi = async () => {
      await t.mockInput.typeText("hi")
      await shows(t, "hello(who)")
      t.mockInput.pressEscape()
      await until(t, (f) => !f.includes("hello(who)"), "the list closed")
    }
    await typeHi()
    t.mockInput.pressTab()
    await t.mockInput.typeText("|")
    // Tab indented; F8 completes.
    await until(t, (f) => /1 {2}hi\s+\|/.test(f), "the indent")
    await Bun.sleep(200)
    t.mockInput.pressEscape()
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes(" 2 "), "the second line")
    await typeHi()
    t.mockInput.pressKey("F8")
    await shows(t, "hello(who)")
  })

  test("editor.tabCompletion: Tab after a prefix inserts the snippet; a choice shows its options", async () => {
    const userSettings = JSON.stringify({ "security.workspace.trust.enabled": false, "editor.tabCompletion": "onlySnippets" })
    const { t, config } = await setup("app.js", { files: { "app.js": "\n" }, size, kitty: true, userSettings })
    mkdirSync(join(config, "snippets"))
    writeFileSync(join(config, "snippets/all.code-snippets"), JSON.stringify({ Pick: { prefix: "pk", body: "mode=${1|fast,slow|}" } }))
    await shows(t, "JavaScript")
    await t.mockInput.typeText("pk")
    t.mockInput.pressTab()
    await shows(t, "mode=fast")
    await shows(t, "slow")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "mode=slow")
  })

  test("Insert Snippet picks a snippet; Shift+Tab goes back; Escape leaves snippet mode", async () => {
    const { t, config } = await setup("app.js", { files: { "app.js": "\n" }, size, kitty: true })
    mkdirSync(join(config, "snippets"))
    writeFileSync(join(config, "snippets/javascript.json"), snippets)
    await shows(t, "JavaScript")
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText("Snippets: Insert Snippet")
    await shows(t, "Snippets: Insert Snippet")
    t.mockInput.pressEnter()
    await shows(t, "Select a snippet")
    t.mockInput.pressEnter()
    await shows(t, "console.log(msg, value);")
    t.mockInput.pressTab()
    t.mockInput.pressTab({ shift: true })
    await t.mockInput.typeText("a")
    await shows(t, "console.log(a, value);")
    t.mockInput.pressEscape()
    t.mockInput.pressTab()
    await t.mockInput.typeText("b")
    await until(t, (f) => /console\.log\(a\s+b, value\);/.test(f), "a tab inserted, not a jump")
  })
})

describe("markdown preview", () => {
  const size = { width: 120, height: 30 }
  const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the text.\n`)
  // Line 0 the title, line 2 the links, Paragraph n on line 2n + 2, Usage on line 64.
  const README = [
    "# Project",
    "",
    "Read the [guide](docs/guide.md), see [usage](#usage), visit [the site](https://example.com) or [run it](command:workbench.action.quit).",
    "",
    ...paragraphs,
    "## Usage",
    "",
    "Run `vstui` in a folder.",
    "",
    "```rust",
    "fn main() {}",
    "```",
    "",
  ].join("\n")
  const GUIDE = "# Guide\n\nThe guide's text.\n\n## Setup\n\nSet it up.\n\n[back](../README.md#usage)\n"
  const files = { "README.md": README, "docs/guide.md": GUIDE, "other.md": "# Other\n\nAnother file.\n" }

  /** Runs a palette command by its title. */
  async function palette(t: TestRendererSetup, title: string): Promise<void> {
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText(title)
    await shows(t, title)
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(`> ${title}`), "the palette closed")
  }

  /** The column of the side group's left border, from its tab bar row;
   * -1 while there is none. */
  function sideColumn(frame: string): number {
    const row = frame.split("\n")[0] ?? ""
    const preview = row.indexOf("Preview")
    return preview < 0 ? -1 : row.lastIndexOf("│", preview)
  }

  /** The text of each row left and right of the side group's border. */
  function halves(frame: string): { left: string[]; right: string[] } {
    const x = sideColumn(frame)
    const rows = frame.split("\n")
    if (x < 0) return { left: rows, right: [] }
    return { left: rows.map((r) => r.slice(0, x)), right: rows.map((r) => r.slice(x + 1)) }
  }

  /** Clicks the first place `text` shows in the side group, `dx` cells into it. */
  async function clickSide(t: TestRendererSetup, text: string, dx = 1): Promise<void> {
    const frame = await until(t, (f) => halves(f).right.some((r) => r.includes(text)), `${text} in the side group`)
    const at = locate(halves(frame).right.join("\n"), text)
    await t.mockMouse.click(sideColumn(frame) + 1 + at.x + dx, at.y)
  }

  /** The color of a cell of the screen, as `#rrggbb`. */
  function cellColor(t: TestRendererSetup, at: { x: number; y: number }, which: "fg" | "bg"): string {
    let x = 0
    for (const span of t.captureSpans().lines[at.y]!.spans) {
      if (at.x < x + span.width) {
        const [r, g, b] = span[which].toInts()
        return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`
      }
      x += span.width
    }
    throw new Error(`no cell at ${at.x}, ${at.y}`)
  }

  /** The screen position of the first place `text` shows in the side group. */
  function sideAt(t: TestRendererSetup, text: string): { x: number; y: number } {
    const frame = t.captureCharFrame()
    const at = locate(halves(frame).right.join("\n"), text)
    return { x: sideColumn(frame) + 1 + at.x, y: at.y }
  }

  /** Clicks the first place `text` shows, `dx` cells into it. */
  async function clickText(t: TestRendererSetup, text: string, dx = 1): Promise<void> {
    const at = locate(await shows(t, text), text)
    await t.mockMouse.click(at.x + dx, at.y)
  }

  test("Ctrl+Shift+V opens a Markdown preview in place; Ctrl+Shift+V there shows the source again", async () => {
    const { t } = await setup("README.md", { files, size, kitty: true })
    await shows(t, "# Project")
    t.mockInput.pressKey("v", { ctrl: true, shift: true })
    const frame = await shows(t, "Preview README.md")
    expect(frame).not.toContain("# Project")
    expect(frame).toContain("Project")
    expect(frame).toContain("────────")
    expect(frame).toContain("Read the guide, see usage, visit the site or run it.")
    // Both tabs: the source and its preview after it.
    expect(frame).toMatch(/README\.md.*Preview README\.md/)
    t.mockInput.pressKey("v", { ctrl: true, shift: true })
    await shows(t, "# Project")
  })

  test("Markdown: Open Preview from the palette, without the Kitty keyboard; a text file's palette has none", async () => {
    const { t } = await setup("notes.txt", { files, size })
    await shows(t, "hello")
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("Markdown: Open Preview")
    await shows(t, "No results")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("No results"), "the palette closed")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("README")
    t.mockInput.pressEnter()
    await shows(t, "# Project")
    await palette(t, "Markdown: Open Preview")
    await shows(t, "Preview README.md")
    await until(t, (f) => !f.includes("# Project"), "the preview in place of the editor")
  })

  test("the preview shows unsaved edits as they are typed", async () => {
    const { t, root } = await setup("README.md", { files, size })
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await shows(t, "Preview README.md")
    await t.mockInput.typeText("Fresh words ")
    // In the editor at once; in the preview after the update delay.
    await shows(t, "Fresh words # Project")
    await until(t, (f) => halves(f).right.some((r) => r.includes("Fresh words # Project")), "the edit in the preview")
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(README)
  })

  test("Ctrl+K V opens the preview to the side, scrolls with the editor both ways, and Ctrl+K V again closes it", async () => {
    const { t } = await setup("README.md", { files, size, kitty: true })
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    let frame = await until(t, (f) => f.includes("Preview README.md") && f.includes("Paragraph 3 of"), "the side preview")
    // The source keeps the focus: typing goes to the editor.
    const { left, right } = halves(frame)
    expect(left.some((r) => r.includes("# Project"))).toBe(true)
    expect(right.some((r) => r.includes("Project") && !r.includes("#"))).toBe(true)
    // The editor scrolls: the preview shows the same paragraph at its top.
    const editor = locate(frame, "Paragraph 3 of")
    for (let i = 0; i < 4; i++) await t.mockMouse.scroll(editor.x, editor.y, "down")
    frame = await until(
      t,
      (f) => {
        // The editor's first row is under its tabs and breadcrumbs; the preview's, under its tabs.
        const top = /Paragraph \d+ of/.exec(halves(f).left[2] ?? "")?.[0]
        return top !== undefined && (halves(f).right[1] ?? "").includes(top)
      },
      "the preview at the editor's top paragraph",
    )
    expect(halves(frame).right.some((r) => r.includes("Project"))).toBe(false)
    // The preview scrolls to its end (Ctrl+2 focuses it): the editor follows,
    // and the preview stays at its end.
    t.mockInput.pressKey("2", { ctrl: true })
    t.mockInput.pressKey("END")
    frame = await until(t, (f) => halves(f).left.some((r) => r.includes("## Usage")), "the editor at the preview's place")
    await Bun.sleep(400)
    frame = await until(t, (f) => halves(f).right.some((r) => r.includes("fn main() {}")), "the preview still at its end")
    // Ctrl+K V again, from the editor, closes the side preview.
    t.mockInput.pressKey("1", { ctrl: true })
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => !f.includes("Preview README.md"), "the side preview closed")
  })

  test("with a block folded above, the editor follows the preview to the same line", async () => {
    const items = Array.from({ length: 40 }, (_, i) => `- Item ${i + 1}`)
    const text = ["```sh", "a", "b", "c", "d", "```", ...items, ""].join("\n")
    const { t } = await setup("list.md", { files: { "list.md": text }, size, kitty: true })
    await shows(t, "- Item 1")
    // The fence folds once Markdown's ranges came: five lines hidden.
    let folded = false
    for (let i = 0; i < 20 && !folded; i++) {
      t.mockInput.pressKey("[", { ctrl: true, shift: true })
      const deadline = Date.now() + 500
      while (!folded && Date.now() < deadline) {
        await t.renderOnce()
        folded = t.captureCharFrame().includes("```sh …")
        await Bun.sleep(10)
      }
    }
    expect(folded).toBe(true)
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => f.includes("Preview list.md") && halves(f).right.some((r) => r.includes("Item 3")), "the side preview")
    // The preview scrolls a page down (Ctrl+2 focuses it): the editor's top line is the preview's.
    t.mockInput.pressKey("2", { ctrl: true })
    t.mockInput.pressKey("END")
    const item = (row: string | undefined) => /Item (\d+)\b/.exec(row ?? "")?.[1]
    await until(
      t,
      (f) => {
        const top = item(halves(f).right[1])
        return top !== undefined && Number(top) > 5 && item(halves(f).left[2]) === top
      },
      "the editor at the preview's top item",
    )
  })

  test("Ctrl+K V in the focused side preview closes it, and Ctrl+W closes a preview's tab", async () => {
    const { t } = await setup("README.md", { files, size, kitty: true })
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await shows(t, "Preview README.md")
    t.mockInput.pressKey("2", { ctrl: true })
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => !f.includes("Preview README.md"), "the side preview closed")
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await shows(t, "Preview README.md")
    // A click focuses the preview.
    await clickSide(t, "Paragraph 2 of", 0)
    t.mockInput.pressKey("w", { ctrl: true })
    await until(t, (f) => !f.includes("Preview README.md"), "the preview tab closed")
    await shows(t, "# Project")
    // A focused locked preview closes too.
    await palette(t, "Markdown: Open Locked Preview to the Side")
    await shows(t, "[Preview] README.md")
    t.mockInput.pressKey("2", { ctrl: true })
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => !f.includes("[Preview] README.md"), "the locked preview closed")
  })

  test("the side preview wraps its text to its width, again when the sidebar hides or the window resizes", async () => {
    const { t } = await setup("README.md", { files, size })
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    const wraps = (row: string) => (f: string) => halves(f).right.some((r) => r.trimEnd() === ` ${row}`)
    await until(t, wraps("Read the guide, see usage, visit the"), "the text wrapped to the side group")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, wraps("Read the guide, see usage, visit the site or run it."), "one row in a wider side group")
    t.resize(70, 30)
    await until(t, wraps("Read the guide, see usage,"), "the text wrapped to a narrow window")
  })

  test("a press soon after a click asked about a web link does not answer the question", async () => {
    const opened: string[] = []
    const doc = "Line one  \n[the site](https://example.com) now and then.\n"
    const { t } = await setup("site.md", { files: { "site.md": doc }, size, openExternal: (url) => opened.push(url) > 0 })
    await shows(t, "[the site]")
    await palette(t, "Markdown: Open Preview")
    const frame = await until(t, (f) => f.includes("Preview site.md") && !f.includes("[the site]"), "the preview")
    const at = locate(frame, "the site")
    await t.mockMouse.click(at.x + 1, at.y)
    // The question's items cover the link: the second press of a double
    // click lands on Open.
    const asked = await shows(t, "Do you want vstui to open the external website?")
    expect(asked.split("\n")[at.y]).toContain("Open")
    await t.mockMouse.click(at.x + 1, at.y)
    // Keys come after the press: once Escape closed the question, the press was handled.
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("Do you want vstui"), "the question closed")
    expect(opened).toEqual([])
    // A double click asks once, and its second press answers nothing.
    await t.mockMouse.doubleClick(at.x + 1, at.y)
    await shows(t, "Do you want vstui to open the external website?")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("Do you want vstui"), "the question closed")
    expect(opened).toEqual([])
    // Past the double click time, a click on Open answers.
    await Bun.sleep(700)
    await t.mockMouse.click(at.x + 1, at.y)
    await shows(t, "Do you want vstui to open the external website?")
    await Bun.sleep(700)
    await t.mockMouse.click(at.x + 1, at.y)
    await until(t, () => opened.length === 1, "the opener")
    expect(opened).toEqual(["https://example.com"])
  })

  test("a double click on a Markdown link follows it once and opens no source", async () => {
    const docs = { "a.md": "# A\n\nGo [to b](b.md) now.\n", "b.md": "# B\n\nGo [to c](c.md) now.\n", "c.md": "# C\n\nThe end.\n" }
    const { t } = await setup("a.md", { files: docs, size })
    await shows(t, "Go [to b](b.md)")
    await palette(t, "Markdown: Open Preview")
    const frame = await until(t, (f) => f.includes("Preview a.md") && !f.includes("Go [to b]"), "the preview")
    const at = locate(frame, "to b")
    await t.mockMouse.doubleClick(at.x + 1, at.y)
    await shows(t, "Preview b.md")
    // Keys come after the presses: once the palette shows, both were handled.
    t.mockInput.pressKey("F1")
    await shows(t, "> ")
    t.mockInput.pressEscape()
    const after = await until(t, (f) => f.includes("Go to c now."), "b.md in the preview")
    expect(after).not.toContain("Go [to c](c.md)")
    expect(after).not.toContain("The end.")
    expect(after).toContain("Preview b.md")
  })

  test("a double click in the preview opens the source at that line", async () => {
    const { t } = await setup("README.md", { files, size })
    await shows(t, "# Project")
    await palette(t, "Markdown: Open Preview")
    const frame = await until(t, (f) => f.includes("Preview README.md") && !f.includes("# Project"), "the preview")
    const at = locate(frame, "Paragraph 3 of")
    await t.mockMouse.doubleClick(at.x + 2, at.y)
    // Paragraph 3 is on line 8.
    await shows(t, "Ln 9, Col 1")
    await shows(t, "# Project")
  })

  test("links: a Markdown file opens in the preview, an anchor scrolls to its heading, a command link is refused", async () => {
    const e = await setup("README.md", { files, size })
    const { t } = e
    await shows(t, "# Project")
    await palette(t, "Markdown: Open Preview")
    await until(t, (f) => f.includes("Preview README.md") && !f.includes("# Project"), "the preview")
    await clickText(t, "guide,")
    await shows(t, "Preview guide.md")
    await shows(t, "The guide's text.")
    // Back to README at its Usage heading.
    await clickText(t, "back")
    let frame = await shows(t, "Preview README.md")
    frame = await until(t, (f) => !f.includes("Paragraph 3 of") && f.includes("Usage"), "README at Usage")
    // The anchor of the same document.
    t.mockInput.pressKey("HOME")
    await shows(t, "Paragraph 3 of")
    await clickText(t, "usage,")
    frame = await until(t, (f) => !f.includes("Paragraph 3 of") && f.includes("Run vstui in a folder."), "the Usage heading")
    t.mockInput.pressKey("HOME")
    await clickText(t, "run it")
    await shows(t, "vstui does not open command: links from a Markdown preview.")
    expect(e.quits).toBe(0)
  })

  test("a web link asks first: Open runs the opener with the URL, Copy copies it, Cancel does nothing", async () => {
    const opened: string[] = []
    const e = await setup("README.md", { files, size, openExternal: (url) => opened.push(url) > 0 })
    const { t } = e
    await shows(t, "# Project")
    await palette(t, "Markdown: Open Preview")
    await until(t, (f) => f.includes("Preview README.md") && !f.includes("# Project"), "the preview")
    await clickText(t, "the site")
    await shows(t, "Do you want vstui to open the external website?")
    t.mockInput.pressEnter()
    await until(t, () => opened.length === 1, "the opener")
    expect(opened).toEqual(["https://example.com"])
    await clickText(t, "the site")
    await shows(t, "Do you want vstui to open the external website?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await shows(t, "Copied https://example.com")
    expect(e.copied).toContain("https://example.com")
    await clickText(t, "the site")
    await shows(t, "Do you want vstui to open the external website?")
    t.mockInput.pressArrow("down")
    t.mockInput.pressArrow("down")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("Do you want vstui"), "the question closed")
    // The clicked link has the focus: Tab moves on, Shift+Tab back, and
    // Enter follows it: the question again.
    t.mockInput.pressTab()
    t.mockInput.pressTab({ shift: true })
    t.mockInput.pressEnter()
    await shows(t, "Do you want vstui to open the external website?")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("Do you want vstui"), "the question closed")
    expect(opened).toEqual(["https://example.com"])
  })

  test("an unlocked side preview follows the active Markdown editor and its own links; a locked one keeps its file", async () => {
    const { t } = await setup("README.md", { files, size })
    await shows(t, "# Project")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await shows(t, "Preview README.md")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("other.md")
    t.mockInput.pressEnter()
    await shows(t, "# Other")
    await shows(t, "Preview other.md")
    // A text file is no Markdown editor: the preview keeps its file.
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("notes.txt")
    t.mockInput.pressEnter()
    await shows(t, "hello")
    await shows(t, "Preview other.md")
    // A link in the side preview: the preview shows its file, and stays.
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("README.md")
    t.mockInput.pressEnter()
    await shows(t, "Preview README.md")
    await clickSide(t, "guide,")
    await shows(t, "Preview guide.md")
    await Bun.sleep(400)
    expect(await shows(t, "Preview guide.md")).toContain("The guide's text.")
    // Locked, it keeps its file when another Markdown editor is active.
    await palette(t, "Markdown: Toggle Preview Locking")
    await shows(t, "[Preview] guide.md")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("other.md")
    t.mockInput.pressEnter()
    await shows(t, "# Other")
    await Bun.sleep(400)
    expect(await shows(t, "[Preview] guide.md")).toContain("The guide's text.")
    // Closing the source of a preview does not close the preview.
    t.mockInput.pressKey("w", { ctrl: true })
    await until(t, (f) => !f.includes("# Other"), "other.md closed")
    expect(await shows(t, "[Preview] guide.md")).toContain("The guide's text.")
  })

  test("Markdown: Open Locked Preview to the Side, and Show Source from the preview", async () => {
    const { t } = await setup("README.md", { files, size, kitty: true })
    await shows(t, "# Project")
    await palette(t, "Markdown: Open Locked Preview to the Side")
    await shows(t, "[Preview] README.md")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("other.md")
    t.mockInput.pressEnter()
    await shows(t, "# Other")
    await Bun.sleep(400)
    const frame = await shows(t, "[Preview] README.md")
    expect(halves(frame).right.join("\n")).toContain("Paragraph 3 of")
    expect(halves(frame).right.join("\n")).not.toContain("Another file.")
    // Show Source opens the preview's file at the preview's place.
    t.mockInput.pressKey("2", { ctrl: true })
    t.mockInput.pressKey("END")
    await palette(t, "Markdown: Show Source")
    await until(t, (f) => halves(f).left.some((r) => r.includes("## Usage")), "README at the preview's place")
  })

  test("the preview takes the Markdown colors of Dark Modern and Light Modern", async () => {
    const doc = "# Colors\n\nA [link](other.md) and `inline` code.\n\n> Quoted text\n\n```\nplain block\n```\n"
    const { t } = await setup("colors.md", { files: { ...files, "colors.md": doc }, size })
    await shows(t, "# Colors")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => halves(f).right.some((r) => r.includes("plain block")), "the side preview")
    // Dark Modern's textLink.foreground, editor.foreground, textPreformat.*,
    // textBlockQuote.background and textCodeBlock.background.
    const colors = () => [
      cellColor(t, sideAt(t, "link"), "fg"),
      cellColor(t, sideAt(t, "A "), "fg"),
      cellColor(t, sideAt(t, "A "), "bg"),
      cellColor(t, sideAt(t, "inline"), "fg"),
      cellColor(t, sideAt(t, "inline"), "bg"),
      cellColor(t, sideAt(t, "Quoted"), "bg"),
      cellColor(t, sideAt(t, "plain block"), "bg"),
    ]
    /** The colors once the preview shows; the picker may cover it a while. */
    const shown = () => {
      try {
        return colors()
      } catch {
        return []
      }
    }
    await until(t, () => shown()[0] === "#4daafc", "Dark Modern's link color")
    expect(colors()).toEqual(["#4daafc", "#cccccc", "#1f1f1f", "#d0d0d0", "#3c3c3c", "#2b2b2b", "#2b2b2b"])
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
    await t.mockInput.typeText("light modern")
    t.mockInput.pressEnter()
    await until(t, () => shown()[0] === "#005fb8" && !t.captureCharFrame().includes("Select Color Theme"), "Light Modern's link color")
    // textPreformat.background is #0000001F on the white editor.
    expect(colors()).toEqual(["#005fb8", "#3b3b3b", "#ffffff", "#3b3b3b", "#e0e0e0", "#f8f8f8", "#f8f8f8"])
  })

  test("keybindings.json moves Markdown: Open Preview to another key", async () => {
    const keybindings = JSON.stringify([
      { key: "ctrl+shift+v", command: "-markdown.showPreview" },
      { key: "f7", command: "markdown.showPreview", when: "editorLangId == markdown" },
    ])
    const { t } = await setup("README.md", { files, size, kitty: true, keybindings })
    await shows(t, "# Project")
    t.mockInput.pressKey("v", { ctrl: true, shift: true })
    // Keys are handled in order: once the palette shows what was typed in
    // it, Ctrl+Shift+V was handled.
    t.mockInput.pressKey("F1")
    await t.mockInput.typeText("handled")
    const frame = await shows(t, "handled")
    expect(frame).not.toContain("Preview README.md")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("handled") && f.includes("# Project"), "the palette closed, and the source still there")
    // The new key opens the preview in place of the source.
    t.mockInput.pressKey("F7")
    await until(t, (f) => f.includes("Preview README.md") && !f.includes("# Project") && f.includes("Paragraph 1 of"), "the preview by F7")
  })

  test("with Kitty graphics a local image draws inline; an image outside the workspace shows its text", async () => {
    const outside = tempDir("vstui-outside-")
    const png = readFileSync(join(import.meta.dir, "../assets/icons/explorer.png"))
    writeFileSync(join(outside, "secret.png"), png)
    const doc = "# Pictures\n\n![icon](img/icon.png)\n\nBetween.\n\n![secret](secret.png)\n\n![web](https://example.com/a.png)\n"
    const { t, root } = await setup(undefined, { files: { "pics.md": doc }, size })
    mkdirSync(join(root, "img"))
    writeFileSync(join(root, "img/icon.png"), png)
    symlinkSync(join(outside, "secret.png"), join(root, "secret.png"))
    await shows(t, "EXPLORER")
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("pics.md")
    t.mockInput.pressEnter()
    await shows(t, "# Pictures")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await shows(t, "Preview pics.md")
    const images = () => {
      const found: ImageRenderable[] = []
      const walk = (node: Renderable) => {
        // The activity bar's icons are images too: only the preview's count.
        if (node instanceof ImageRenderable && node.source !== undefined && node.x > 40) found.push(node)
        for (const child of node.getChildren()) walk(child as Renderable)
      }
      walk(t.renderer.root)
      return found
    }
    const frame = await until(t, (f) => images().length === 1 && f.includes("Between."), "the image inline")
    const image = images()[0]!
    const between = locate(frame, "Between.")
    expect(image.y).toBeLessThan(between.y)
    expect(image.height).toBeGreaterThan(1)
    expect(frame).toContain("[image: secret] secret.png")
    expect(frame).toContain("[image: web] https://example.com/a.png")
  })

  test("a hostile document opens in the preview, and the window stays responsive", async () => {
    // Deep nesting last: markdown-it (as in VS Code) drops what is deeper
    // than its nesting limit.
    const hostile = [
      "# Hostile",
      "$a ".repeat(100_000),
      `|${" h |".repeat(40)}\n|${"-|".repeat(40)}\n${`|${" cell |".repeat(40)}\n`.repeat(3000)}`,
      "![a](b.png) ".repeat(5000),
      "word ".repeat(100_000),
      `<div>\n${"<b x\n<a 'y\n".repeat(15_000)}`,
      `${"> ".repeat(20_000)}deep`,
      `${"- ".repeat(20_000)}deep`,
    ].join("\n\n")
    const { t } = await setup(undefined, { files: { "hostile.md": hostile }, size })
    await shows(t, "EXPLORER")
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("hostile.md")
    t.mockInput.pressEnter()
    await shows(t, "hostile.md")
    // It shows soon (about 0.3 s here; a slow CI machine has ten times that).
    const opening = performance.now()
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("v")
    await until(t, (f) => halves(f).right.some((r) => r.includes("Hostile")), "the preview")
    expect(performance.now() - opening).toBeLessThan(3000)
    // A key after it is answered soon: the preview did not freeze the window.
    const start = performance.now()
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
    expect(performance.now() - start).toBeLessThan(2000)
  })

  test("Go to Definition on a relative link opens the linked file at its heading", async () => {
    const doc = "# Links\n\nSee [the setup](docs/guide.md#setup) first.\n"
    const { t } = await setup("links.md", { files: { ...files, "links.md": doc }, size })
    await shows(t, "See [the setup]")
    await clickText(t, "the setup", 2)
    await shows(t, "Ln 3")
    t.mockInput.pressKey("F12")
    await shows(t, "Set it up.")
    // ## Setup is line 5 of guide.md.
    await shows(t, "Ln 5, Col 1")
  })

  test("Go to Symbol in Editor lists a Markdown file's headings", async () => {
    const { t } = await setup("README.md", { files, size, kitty: true })
    await shows(t, "# Project")
    t.mockInput.pressKey("o", { ctrl: true, shift: true })
    await shows(t, "# Project")
    await shows(t, "## Usage")
    await t.mockInput.typeText("usage")
    t.mockInput.pressEnter()
    await shows(t, "Ln 65,")
  })
})

describe("command palette", () => {
  const size = { width: 100, height: 24 }
  const files = { "README.md": "# Project\n\nSome text.\n" }

  /** Opens the palette and types `query`. */
  async function search(t: TestRendererSetup, query: string): Promise<string> {
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText(query)
    return shows(t, `>${query}`)
  }

  /** Closes the palette. */
  async function close(t: TestRendererSetup): Promise<void> {
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("> ") && !f.split("\n")[1]?.includes(">"), "the palette closed")
  }

  /** Runs a command from the palette by its title. */
  async function run(t: TestRendererSetup, title: string): Promise<void> {
    await search(t, title)
    await until(t, (f) => (f.split("\n")[2] ?? "").includes(title), `${title} first`)
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(`>${title}`), "the palette closed")
  }

  /** The palette's item rows, without the query line, once it shows `first` first. */
  async function rows(t: TestRendererSetup, first: string): Promise<string[]> {
    const frame = await until(t, (f) => (f.split("\n")[1] ?? "").includes(">") && (f.split("\n")[2] ?? "").includes(first), `${first} first`)
    return frame.split("\n").slice(2, 12)
  }

  test("Toggle Preview Locking only with a Markdown preview active; there it runs", async () => {
    const { t } = await setup(undefined, { files, size })
    await shows(t, "EXPLORER")
    await search(t, "toggle preview lock")
    await shows(t, "No results")
    await close(t)
    t.mockInput.pressKey("p", { ctrl: true })
    await t.mockInput.typeText("README")
    t.mockInput.pressEnter()
    await shows(t, "# Project")
    // A Markdown editor: its preview can open; the preview's commands wait for it.
    await search(t, "toggle preview lock")
    await shows(t, "No results")
    await close(t)
    await run(t, "Markdown: Open Preview")
    await shows(t, "Preview README.md")
    await search(t, "toggle preview lock")
    await shows(t, "Markdown: Toggle Preview Locking")
    t.mockInput.pressEnter()
    await shows(t, "[Preview] README.md")
  })

  test("Debug: Continue is not listed without a debug session; Start Debugging is", async () => {
    const { t } = await setup("a.rs", { size })
    await shows(t, "fn main")
    await search(t, "Debug: Continue")
    await shows(t, "No results")
    await close(t)
    await search(t, "Debug: Start Debugging")
    await until(t, (f) => (f.split("\n")[2] ?? "").includes("Debug: Start Debugging"), "Start Debugging")
  })

  test("recently used commands come first; Clear Command History empties the list", async () => {
    const { t, config } = await setup("a.rs", { size })
    await shows(t, "fn main")
    await run(t, "View: Toggle Panel")
    await shows(t, "PROBLEMS")
    await run(t, "View: Toggle Sidebar")
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
    t.mockInput.pressKey("F1")
    let list = await rows(t, "View: Toggle Sidebar")
    expect(list[0]).toMatch(/View: Toggle Sidebar +Ctrl\+B {2}recently used/)
    expect(list[1]).toContain("View: Toggle Panel")
    expect(list[1]).not.toContain("recently used")
    expect(list[2]).toContain("other commands")
    expect(JSON.parse(readFileSync(join(config, "command-history.json"), "utf8"))).toEqual([
      "workbench.action.toggleSidebarVisibility",
      "workbench.action.togglePanel",
    ])
    // While typing, the order is the match order, without labels.
    await t.mockInput.typeText("toggle panel")
    expect((await rows(t, "View: Toggle Panel")).join("\n")).not.toContain("recently used")
    await close(t)
    await run(t, "Clear Command History")
    await shows(t, "Do you want to clear the history of recently used commands?")
    await shows(t, "This action is irreversible!")
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes("Do you want to clear"), "the question answered")
    t.mockInput.pressKey("F1")
    // All commands, by title.
    list = await rows(t, "Agents: Chats")
    expect(list[1]).toContain("Agents: New Chat")
    expect(list[2]).toContain("Agents: Open Chat")
    expect(list.join("\n")).not.toContain("recently used")
    expect(list.join("\n")).not.toContain("other commands")
    expect(JSON.parse(readFileSync(join(config, "command-history.json"), "utf8"))).toEqual([])
  })

  test("workbench.commandPalette.history 0 keeps no history", async () => {
    const { t, config } = await setup("a.rs", { size, userSettings: '{ "workbench.commandPalette.history": 0 }' })
    await shows(t, "fn main")
    await run(t, "View: Toggle Panel")
    await shows(t, "PROBLEMS")
    t.mockInput.pressKey("F1")
    expect((await rows(t, "Agents: Chats")).join("\n")).not.toContain("recently used")
    expect(existsSync(join(config, "command-history.json"))).toBe(false)
  })

  test("workbench.commandPalette.preserveInput: the palette opens on the last input, selected", async () => {
    const { t } = await setup("a.rs", { size, userSettings: '{ "workbench.commandPalette.preserveInput": true }' })
    await shows(t, "fn main")
    await run(t, "View: Toggle Panel")
    await shows(t, "PROBLEMS")
    t.mockInput.pressKey("F1")
    await shows(t, ">View: Toggle Panel")
    // Typing replaces the selected filter; the > stays.
    await t.mockInput.typeText("toggle sidebar")
    await shows(t, ">toggle sidebar")
    await close(t)
  })
})

describe("folding, outline and breadcrumbs", () => {
  const FAKE = join(import.meta.dir, "fixtures/fake-language-server.ts")
  const lsp = JSON.stringify({ "vstui.languageServers": { rust: { command: [process.execPath, FAKE] } } })
  const size = { width: 100, height: 24 }
  const code = "fn main() {\n    let a = 1;\n    let b = 2;\n}\nfn other() {\n    call();\n}\n"
  /** The function icon in front of a symbol (Nerd Font codicon). */
  const FN = ""

  const chord = (t: TestRendererSetup, key: string, modifiers: { ctrl?: boolean; shift?: boolean } = { ctrl: true }) => {
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey(key, modifiers)
  }

  /** Runs `act` until the screen matches: for keys that need ranges or
   * symbols the window asks for after a short wait. */
  async function retry(t: TestRendererSetup, act: () => void, pred: (frame: string) => boolean, what: string): Promise<string> {
    for (let i = 0; i < 20; i++) {
      act()
      const deadline = Date.now() + 500
      while (Date.now() < deadline) {
        await t.renderOnce()
        const frame = t.captureCharFrame()
        if (pred(frame)) return frame
        await Bun.sleep(10)
      }
    }
    return until(t, pred, what)
  }

  /** Runs a command from the palette by its title. */
  async function palette(t: TestRendererSetup, title: string): Promise<void> {
    t.mockInput.pressKey("F1")
    await shows(t, ">")
    await t.mockInput.typeText(title)
    await until(t, (f) => (f.split("\n")[2] ?? "").includes(title), `${title} first`)
    t.mockInput.pressEnter()
    await until(t, (f) => !f.includes(`>${title}`), "the palette closed")
  }

  /** The side bar's rows below its OUTLINE header. */
  const outlineRows = (frame: string) => {
    const rows = frame.split("\n").map((r) => r.slice(ACTIVITY_WIDTH, ACTIVITY_WIDTH + 28))
    return rows.slice(rows.findIndex((r) => r.includes("OUTLINE")) + 1)
  }

  /** The background color of a cell, as `#rrggbb`. */
  function bgAt(t: TestRendererSetup, x: number, y: number): string {
    let at = 0
    for (const span of t.captureSpans().lines[y]!.spans) {
      if (x < at + span.width) return span.bg.toInts().slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")
      at += span.width
    }
    return ""
  }

  /** Renders until `pred` holds, or fails after 10 s. */
  async function settle(t: TestRendererSetup, pred: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      await t.renderOnce()
      if (pred()) return
      await Bun.sleep(5)
    }
    throw new Error(`never ${what}:\n${t.captureCharFrame()}`)
  }

  /** The background color of the outline row that shows `name`. */
  function outlineBg(t: TestRendererSetup, name: string): string {
    const frame = t.captureCharFrame()
    const rows = frame.split("\n")
    const header = rows.findIndex((r) => r.slice(ACTIVITY_WIDTH, ACTIVITY_WIDTH + 28).includes("OUTLINE"))
    const y = rows.findIndex((r, i) => i > header && r.slice(ACTIVITY_WIDTH, ACTIVITY_WIDTH + 28).includes(name))
    return bgAt(t, ACTIVITY_WIDTH + 1, y)
  }

  test("Ctrl+Shift+[ folds the block at the cursor and … shows; Down skips it; Ctrl+Shift+] opens it", async () => {
    const { t } = await setup("f.rs", { files: { "f.rs": code }, size, kitty: true })
    await shows(t, "let a = 1;")
    t.mockInput.pressKey("[", { ctrl: true, shift: true })
    let frame = await until(t, (f) => f.includes("›fn main() { …") && !f.includes("let a = 1;"), "the folded block")
    expect(frame).toContain("}")
    t.mockInput.pressArrow("down")
    await shows(t, "Ln 4, Col 1")
    t.mockInput.pressArrow("up")
    await shows(t, "Ln 1, Col 1")
    t.mockInput.pressKey("]", { ctrl: true, shift: true })
    frame = await until(t, (f) => f.includes("let a = 1;") && !f.includes("{ …"), "the open block")
    t.mockInput.pressArrow("down")
    await shows(t, "Ln 2, Col 1")
  })

  test("Ctrl+K Ctrl+0 folds all and Ctrl+K Ctrl+J unfolds all", async () => {
    const { t } = await setup("f.rs", { files: { "f.rs": code }, size, kitty: true })
    await shows(t, "call();")
    chord(t, "0")
    await until(t, (f) => f.includes("fn main() { …") && f.includes("fn other() { …") && !f.includes("call();"), "everything folded")
    chord(t, "j")
    await until(t, (f) => f.includes("let b = 2;") && f.includes("call();") && !f.includes("{ …"), "everything open")
  })

  test("a click on a fold marker folds its block, and a click on › opens it", async () => {
    const { t } = await setup("f.rs", { files: { "f.rs": code }, size })
    const at = locate(await shows(t, "fn other() {"), "fn other() {")
    await t.mockMouse.click(at.x - 1, at.y)
    await until(t, (f) => f.includes("›fn other() { …") && !f.includes("call();"), "the folded block")
    // The cursor stays where it was: on line 1.
    expect(t.captureCharFrame()).toContain("Ln 1, Col 1")
    await t.mockMouse.click(at.x - 1, at.y)
    await until(t, (f) => f.includes("call();") && !f.includes("{ …"), "the open block")
  })

  test("the language server's folding ranges are used: Ctrl+K Ctrl+/ folds its comment blocks", async () => {
    const text = "// one\n// two\n// three\nfn main() {\n    let a = 1;\n}\n"
    const { t } = await setup("b.rs", { files: { "b.rs": text }, userSettings: lsp, size, kitty: true })
    await until(t, (f) => f.includes("⊗ "), "the language server")
    // Indentation alone finds no range in the comment lines.
    await retry(t, () => chord(t, "/"), (f) => f.includes("// one …") && !f.includes("// two"), "the folded comment")
    expect(t.captureCharFrame()).toContain("let a = 1;")
  })

  test("the outline lists the language server's symbols, follows the cursor, and Enter goes to one", async () => {
    const text = "fn alpha() {\n    let a = 1;\n}\n\nfn omega() {\n    alpha();\n}\n"
    const { t } = await setup("src/main.rs", { files: { "src/main.rs": text }, userSettings: lsp, size })
    await until(t, (f) => f.includes("⊗ "), "the language server")
    await palette(t, "Explorer: Focus on Outline View")
    await until(t, (f) => outlineRows(f).some((r) => r.includes(`${FN} alpha`)) && outlineRows(f).some((r) => r.includes(`${FN} omega`)), "the symbols")
    // The cursor is in alpha: its row is selected, in the focused list's color.
    const focused = outlineBg(t, "alpha")
    const plain = outlineBg(t, "omega")
    expect(plain).not.toBe(focused)
    // Escape goes back to the editor: the selection keeps an unfocused color.
    t.mockInput.pressEscape()
    await settle(t, () => outlineBg(t, "alpha") !== focused, "an unfocused selection")
    const selected = outlineBg(t, "alpha")
    expect(selected).not.toBe(plain)
    // The outline follows the cursor into omega.
    for (let i = 0; i < 5; i++) t.mockInput.pressArrow("down")
    await shows(t, "Ln 6, Col 1")
    await settle(t, () => outlineBg(t, "omega") === selected && outlineBg(t, "alpha") === plain, "omega selected")
    // In the outline, Up selects alpha and Enter goes there: the editor has the focus.
    await palette(t, "Explorer: Focus on Outline View")
    t.mockInput.pressArrow("up")
    t.mockInput.pressEnter()
    await shows(t, "Ln 1, Col 4")
    t.mockInput.pressKey("END")
    await t.mockInput.typeText(" // x")
    await shows(t, "fn alpha() { // x")
  })

  test("the outline lists a Markdown file's headings, nested; typing filters them", async () => {
    const files = { "doc.md": "# Title\n\nintro\n\n## Usage\n\ntext\n\n## Notes\n\nmore\n" }
    const { t } = await setup("doc.md", { files, size })
    await shows(t, "## Usage")
    await palette(t, "Explorer: Focus on Outline View")
    const frame = await until(t, (f) => outlineRows(f).some((r) => r.includes("Notes")), "the headings")
    const rows = outlineRows(frame)
    const title = rows.findIndex((r) => r.includes("Title"))
    expect(rows[title + 1]).toMatch(/^ {3,}.*Usage/)
    expect(rows[title + 2]).toContain("Notes")
    expect(rows[title + 1]!.indexOf("Usage")).toBeGreaterThan(rows[title]!.indexOf("Title"))
    await t.mockInput.typeText("not")
    await until(t, (f) => outlineRows(f).some((r) => r.includes("Notes")) && !outlineRows(f).some((r) => r.includes("Usage")), "the filtered outline")
  })

  test("breadcrumbs show the folders, the file and the symbol at the cursor; Ctrl+Shift+. lists its siblings", async () => {
    const text = "fn helper() {\n}\n\nfn main() {\n    helper();\n}\n"
    const files = { "src/main.rs": text, "src/util.rs": "fn util() {}\n" }
    const { t } = await setup("src/main.rs", { files, userSettings: lsp, size, kitty: true })
    await until(t, (f) => f.includes("⊗ "), "the language server")
    // No side bar: its file tree has the same names.
    t.mockInput.pressKey("b", { ctrl: true })
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("down")
    await shows(t, "Ln 5, Col 1")
    await shows(t, `src › main.rs › ${FN} main`)
    // Ctrl+Shift+. focuses the last segment and lists the symbols beside it.
    t.mockInput.pressKey(".", { ctrl: true, shift: true })
    await until(t, (f) => f.includes(`${FN} helper`) && f.includes(`${FN} main`), "the symbol picker")
    t.mockInput.pressArrow("up")
    t.mockInput.pressEnter()
    await shows(t, "Ln 1, Col 4")
    await shows(t, `src › main.rs › ${FN} helper`)
    // Ctrl+Shift+; focuses the bar; Left goes to the file; Enter lists its folder.
    t.mockInput.pressKey(";", { ctrl: true, shift: true })
    t.mockInput.pressArrow("left")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("  util.rs"), "the folder picker")
    await t.mockInput.typeText("util")
    t.mockInput.pressEnter()
    await shows(t, "fn util() {}")
    await shows(t, "src › util.rs")
  })

  test("while the breadcrumbs have the focus, keys no command of theirs takes leave the file alone", async () => {
    const { t } = await setup("src/main.rs", { files: { "src/main.rs": "fn helper() {\n}\n" }, size, kitty: true })
    await shows(t, "fn helper")
    // No side bar: its file tree has the same names as the folder picker.
    t.mockInput.pressKey("b", { ctrl: true })
    t.mockInput.pressKey(";", { ctrl: true, shift: true })
    await t.mockInput.typeText("zz")
    // Escape gives the editor the focus back: its keys type again.
    t.mockInput.pressEscape()
    await t.mockInput.typeText("y")
    await shows(t, "yfn helper() {")
    // Escape from a segment's picker leaves the focus on the bar.
    t.mockInput.pressKey(".", { ctrl: true, shift: true })
    await shows(t, "  main.rs")
    t.mockInput.pressEscape()
    await until(t, (f) => !f.includes("  main.rs"), "the picker closed")
    await t.mockInput.typeText("zz")
    t.mockInput.pressEscape()
    await t.mockInput.typeText("w")
    const frame = await shows(t, "ywfn helper() {")
    expect(frame).not.toContain("zz")
  })

  test("the segment with the keyboard focus is always drawn, highlighted, in a cut bar", async () => {
    const path = "아주긴폴더이름/또다른긴폴더이름입니다/문서.md"
    const text = "# 첫 제목\n\n## 두번째 수준의 아주 긴 한국어 제목입니다\n\n본문입니다.\n"
    const { t } = await setup(path, { files: { [path]: text }, size: { width: 80, height: 24 }, kitty: true })
    await shows(t, "본문입니다.")
    t.mockInput.pressKey("b", { ctrl: true })
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("down")
    await until(t, (f) => f.includes("Ln 5, Col 1") && f.includes("## 두번째 수준의 아주 긴 한국어 제목입니다"), "the cursor in the section")
    const barRow = (f: string) => f.split("\n")[1] ?? ""
    await until(t, (f) => barRow(f).includes("…") && !barRow(f).includes("아주긴폴더이름"), "a bar cut on the left")
    t.mockInput.pressKey(";", { ctrl: true, shift: true })
    for (let i = 0; i < 4; i++) t.mockInput.pressArrow("left")
    // The first folder shows, in the focused segment's colors.
    const frame = await until(t, (f) => barRow(f).includes("아주긴폴더이름"), "the focused first folder")
    // Cells, not string indexes: the names are wide chars.
    const row = barRow(frame)
    const name = width(row.slice(0, row.indexOf("아주긴폴더이름")))
    const separator = width(row.slice(0, row.indexOf("›", row.indexOf("아주긴폴더이름"))))
    expect(separator).toBeGreaterThan(name)
    expect(bgAt(t, name, 1)).not.toBe(bgAt(t, separator, 1))
    // Enter lists the workspace folder: the folder in the bar is the one chosen.
    t.mockInput.pressEnter()
    await shows(t, "▸ 아주긴폴더이름")
  })

  test("an extension's folding range and symbol providers feed folding, the outline and the breadcrumbs", async () => {
    function folder(dir: string): void {
      writeExtension(dir, {
        name: "sections",
        manifest: { activationEvents: ["onLanguage:plaintext"] },
        main: `const vscode = require("vscode")
exports.activate = (context) => {
  const text = { language: "plaintext" }
  context.subscriptions.push(
    vscode.languages.registerFoldingRangeProvider(text, {
      provideFoldingRanges: () => [new vscode.FoldingRange(0, 2, vscode.FoldingRangeKind.Region)],
    }),
    vscode.languages.registerDocumentSymbolProvider(text, {
      provideDocumentSymbols: () => [
        new vscode.DocumentSymbol("Section", "three lines", vscode.SymbolKind.Class, new vscode.Range(0, 0, 2, 5), new vscode.Range(0, 0, 0, 5)),
      ],
    }),
  )
}`,
      })
    }
    const files = { "e.txt": "alpha\nbeta\ngamma\ndelta\n" }
    const { t } = await setup("e.txt", { files, size, kitty: true, extensions: true, installed: folder })
    await shows(t, "gamma")
    // Ctrl+K Ctrl+8 folds the regions: the extension's range is one.
    await retry(t, () => chord(t, "8"), (f) => f.includes("alpha …") && !f.includes("beta"), "the folded region")
    await until(t, (f) => f.includes("e.txt › ") && f.includes("Section"), "the symbol in the breadcrumbs")
    await palette(t, "Explorer: Focus on Outline View")
    await until(t, (f) => outlineRows(f).some((r) => r.includes("Section three lines")), "the symbol in the outline")
  })
})
