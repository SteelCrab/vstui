// End-to-end: the real server binary behind the real UI, on a test terminal.

import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { dirname, join } from "node:path"
import { ImageRenderable, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import type { RemoteFolder } from "@vstui/protocol"
import type { LaunchTarget } from "../src/cli"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { ACTIVITY_WIDTH } from "../src/panels"
import { STALL_MS, Workbench } from "../src/workbench"
import { inProcess, writeExtension } from "./extension-harness"
import { sampleExtension, vsix } from "./zip-writer"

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
}
let env: Env | null = null

type Options = {
  size?: { width: number; height: number }
  renderBeforeOpen?: boolean
  kitty?: boolean
  git?: boolean
  /** More files in the workspace. */
  files?: Record<string, string>
  /** The text of the user settings.json. */
  userSettings?: string
  /** The text of the user keybindings.json. */
  keybindings?: string
  /** Runs an extension host (in this process) on an empty extensions folder. */
  extensions?: boolean
  /** Fills the extensions folder before the window starts. */
  installed?: (extensionsDir: string) => void
  /** The window shows this folder of a remote host. */
  remote?: RemoteFolder
  /** The recent remote folders file. */
  recentRemotes?: RemoteFolder[]
}

/** Runs git in `dir`; returns its stdout. */
function gitIn(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`)
  return r.stdout.toString()
}

async function setup(open?: string, options: Options = {}): Promise<Env> {
  const dir = mkdtempSync(join(tmpdir(), "vstui-wb-"))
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
  const config = mkdtempSync(join(tmpdir(), "vstui-config-"))
  if (options.userSettings !== undefined) writeFileSync(join(config, "settings.json"), options.userSettings)
  if (options.keybindings !== undefined) writeFileSync(join(config, "keybindings.json"), options.keybindings)
  if (options.recentRemotes) writeFileSync(join(config, "recent-remotes.json"), JSON.stringify(options.recentRemotes))
  // Nor the real home folder, where ~/.ssh/config is.
  const home = mkdtempSync(join(tmpdir(), "vstui-home-"))
  const server = spawnServer(SERVER, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: config, HOME: home })
  const { root } = await server.client.call("initialize", {})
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
  const extensionsDir = mkdtempSync(join(tmpdir(), "vstui-extensions-"))
  options.installed?.(extensionsDir)
  const e: Env = { root, config, extensionsDir, t, server, quits: 0, copied: [], switches: [], wb: undefined as never }
  e.wb = new Workbench(t.renderer, server.client, root, {
    onQuit: () => void e.quits++,
    clipboard: { write: (text) => void e.copied.push(text) },
    onSwitch: (target) => void e.switches.push(target),
    remote: options.remote ? { ...options.remote, path: root } : null,
    extensions: options.extensions ? { dir: extensionsDir, launcher: inProcess().launcher } : false,
  })
  await e.wb.start(open ? join(root, open) : undefined)
  env = e
  return e
}

afterEach(async () => {
  if (!env) return
  await env.wb.dispose()
  await env.t.dispose()
  await env.server.stop()
  env = null
})

/** Renders until the screen matches, or fails after a timeout. */
async function until(t: TestRendererSetup, pred: (frame: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + 3000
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
function locate(frame: string, text: string): { x: number; y: number } {
  const rows = frame.split("\n")
  const y = rows.findIndex((r) => r.includes(text))
  if (y < 0) throw new Error(`${text} not on screen`)
  return { x: rows[y]!.indexOf(text), y }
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
  test("shows the explorer, the open file and the cursor position", async () => {
    const { t } = await setup("a.rs")
    const frame = await shows(t, "fn main() {}")
    expect(frame).toContain("EXPLORER")
    expect(frame).toContain("notes.txt")
    expect(frame).toContain("Ln 1, Col 1")
    expect(frame).toContain("rust")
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
    // 40 rows minus the tab bar and the status bar.
    await shows(t, "line 38")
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
    // 23 rows fit six views and settings.
    const images: ImageRenderable[] = []
    const walk = (node: Renderable) => {
      if (node instanceof ImageRenderable && node.source !== undefined) images.push(node)
      for (const child of node.getChildren()) walk(child as Renderable)
    }
    walk(t.renderer.root)
    expect(images.map((i) => [i.x, i.y, i.width, i.height])).toEqual(
      [1, 4, 7, 10, 13, 16, 21].map((y) => [1, y, 4, 2]),
    )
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
    // 11 rows hold three tiles: explorer and search, then settings at the bottom.
    expect(shown).toEqual([1, 4, 9])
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

  test("the extensions icon shows the extensions view", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 16)
    await shows(t, "EXTENSIONS")
    const frame = await shows(t, "INSTALLED  0")
    expect(frame).not.toContain("later stage")
  })

  test("the gear shows the settings view", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 21)
    const frame = await shows(t, "SETTINGS")
    expect(frame).toContain("Tab Size")
    expect(frame).not.toContain("EXPLORER")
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
    await shows(t, "2▎world")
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

  test("a workspace tab size re-renders the editor", async () => {
    const { t, root } = await setup("tabs.txt", { size: tall, files: { "tabs.txt": "\tx\n" } })
    await until(t, (f) => /1 {5}x/.test(f), "x after a tab of 4")
    await openSettings(t)
    t.mockInput.pressTab()
    await pick(t, "tab size")
    t.mockInput.pressEnter()
    await shows(t, "Value: 4")
    t.mockInput.pressBackspace()
    await t.mockInput.typeText("8")
    t.mockInput.pressEnter()
    await until(t, (f) => /1 {9}x/.test(f), "x after a tab of 8")
    expect(readFileSync(join(root, ".vstui/settings.json"), "utf8")).toBe('{\n  "editor.tabSize": 8\n}\n')
  })

  test("line numbers off hides the numbers", async () => {
    const { t } = await setup("a.rs", { size: tall })
    await until(t, (f) => /1 fn main/.test(f), "numbered lines")
    await openSettings(t)
    await pick(t, "line numbers")
    t.mockInput.pressArrow("right")
    await until(t, (f) => f.includes("fn main() {}") && !/1 fn main/.test(f) && !/2 let x/.test(f), "lines without numbers")
  })

  test("diff decorations off hides change marks", async () => {
    const { t, root } = await setup("notes.txt", { git: true, size: tall })
    writeFileSync(join(root, "notes.txt"), "hello\nworld\n")
    await shows(t, "2▎world")
    await openSettings(t)
    await pick(t, "diff")
    t.mockInput.pressEnter()
    await until(t, (f) => f.includes("2 world") && !f.includes("▎world"), "no change mark")
  })

  test("side bar width widens the sidebar", async () => {
    const { t } = await setup("a.rs", { size: tall })
    await openSettings(t)
    const before = locate(await shows(t, "a.rs"), "a.rs").x
    await pick(t, "side bar")
    t.mockInput.pressEnter()
    await shows(t, "Value: 28")
    t.mockInput.pressBackspace()
    t.mockInput.pressBackspace()
    await t.mockInput.typeText("40")
    t.mockInput.pressEnter()
    await until(t, (f) => locate(f, "a.rs").x === before + 12, "a sidebar 12 columns wider")
  })

  test("a broken settings file shows its errors", async () => {
    const { t } = await setup("a.rs", { size: tall, userSettings: '{ "editor.tabSize": }' })
    await until(t, (f) => (f.split("\n").findLast((r) => r.trim()) ?? "").includes("line 1"), "the error in the status bar")
    await openSettings(t)
    await shows(t, "⚠ 1 error in settings.json")
  })

  test("a settings file saved in the editor applies", async () => {
    const { t, root } = await setup("tabs.txt", { size: tall, files: { "tabs.txt": "\tx\n" } })
    await until(t, (f) => /1 {5}x/.test(f), "x after a tab of 4")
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
    await until(t, (f) => /1 {3}x/.test(f), "x after a tab of 2")
  })

  test("Ctrl+, opens settings", async () => {
    const { t } = await setup("a.rs", { kitty: true, size: tall })
    await shows(t, "EXPLORER")
    t.mockInput.pressKey(",", { ctrl: true })
    await shows(t, "SETTINGS")
  })
})

describe("agents", () => {
  const tall = { width: 90, height: 24 }
  const AGENTS_TILE = { x: 2, y: 10 }

  /** User settings that run `body` as a custom agent: an `sh` script that
   * gets the prompt on stdin. */
  function fakeAgent(body: string): string {
    const dir = mkdtempSync(join(tmpdir(), "vstui-fake-agent-"))
    const script = join(dir, "agent.sh")
    writeFileSync(script, body)
    return JSON.stringify({ "agents.provider": "custom", "agents.customCommand": ["sh", script] })
  }

  async function openAgents(t: TestRendererSetup): Promise<void> {
    await t.mockMouse.click(AGENTS_TILE.x, AGENTS_TILE.y)
    await shows(t, "Enter sends")
  }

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

  test("Escape stops a slow agent; Enter while it works is refused", async () => {
    const { t } = await setup(undefined, { size: tall, userSettings: fakeAgent("echo started\nsleep 30\n") })
    await openAgents(t)
    await t.mockInput.typeText("go")
    t.mockInput.pressEnter()
    await shows(t, "started")
    await t.mockInput.typeText("again")
    t.mockInput.pressEnter()
    await shows(t, "The agent is still working")
    t.mockInput.pressEscape()
    await until(t, (f) => f.includes("Stopped.") && !f.includes("Working…"), "the turn stopped")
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
  const REMOTE_TILE = { x: 2, y: 13 }

  /** User settings with a temp SSH config listing `hosts`. */
  function sshConfig(...hosts: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "vstui-ssh-config-"))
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
    await t.mockMouse.click(REMOTE_TILE.x, REMOTE_TILE.y)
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
    await t.mockMouse.click(REMOTE_TILE.x, REMOTE_TILE.y)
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
    await t.mockMouse.click(REMOTE_TILE.x, REMOTE_TILE.y)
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

  test("Close Remote Connection in a local window says it is local", async () => {
    const { t, switches } = await setup(undefined, { size: tall })
    await shows(t, "EXPLORER")
    await palette(t, "Remote: Close Remote Connection")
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

  test("Remote-SSH: Reconnect after a drop, and the REMOTE view offers it", async () => {
    const { t, wb, root, switches } = await setup(undefined, { size: tall, remote: { host: "box", path: "" }, userSettings: sshConfig() })
    await shows(t, "SSH: box")
    wb.disconnected()
    await shows(t, "Disconnected from box")
    t.mockInput.pressEscape()
    await t.mockMouse.click(REMOTE_TILE.x, REMOTE_TILE.y)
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
    expect(t.captureCharFrame()).toContain("1 fn main() {}")
    t.mockInput.pressKey("k", { ctrl: true })
    t.mockInput.pressKey("t", { ctrl: true })
    await shows(t, "Select Color Theme")
  })

  test("errors in keybindings.json show in the status bar", async () => {
    const { t } = await setup("a.rs", { size: wide, keybindings: '[{ "key": "ctrl+nosuchkey", "command": "x" }]' })
    await shows(t, 'Keybindings: "ctrl+nosuchkey" is not a key')
  })

  test("the color theme picker previews, Escape restores, Enter writes the setting", async () => {
    const { t, config } = await setup("long.txt", { size: wide })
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
    expect(readFileSync(join(config, "settings.json"), "utf8")).toBe('{\n  "workbench.colorTheme": "Light Modern"\n}\n')
  })

  test("a theme in settings.json applies at start", async () => {
    const light = await setup("a.rs", { userSettings: '{ "workbench.colorTheme": "Light+" }' })
    await shows(light.t, "let x")
    expect(bgOf(light.t, "let x")).toBe("#ffffff")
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
    await until(t, (f) => /1 {3}x/.test(f), "x after a tab of 2")
  })
})
