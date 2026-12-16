// End-to-end: the real server binary behind the real UI, on a test terminal.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { ImageRenderable, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { ACTIVITY_WIDTH } from "../src/panels"
import { Workbench } from "../src/workbench"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

const FILES = {
  "a.rs": "fn main() {}\nlet x = 1;\n",
  "long.txt": Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n"),
  "notes.txt": "hello\n",
  "src/lib.rs": "pub fn f() {}\n",
}

type Env = { root: string; config: string; t: TestRendererSetup; wb: Workbench; server: ServerProcess; quits: number; copied: string[] }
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
  const server = spawnServer(SERVER, dir, join(dir, "server.log"), { VSTUI_CONFIG_DIR: config })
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
  const e: Env = { root, config, t, server, quits: 0, copied: [], wb: undefined as never }
  e.wb = new Workbench(t.renderer, server.client, root, {
    onQuit: () => void e.quits++,
    clipboard: { write: (text) => void e.copied.push(text) },
  })
  await e.wb.start(open ? join(root, open) : undefined)
  env = e
  return e
}

afterEach(async () => {
  if (!env) return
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
    await t.mockInput.typeText("sidebar")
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

  test("a view of a later stage says so", async () => {
    const { t } = await setup("a.rs", { size: { width: 90, height: 24 } })
    await shows(t, "EXPLORER")
    await t.mockMouse.click(2, 13)
    await shows(t, "REMOTE")
    await shows(t, "later stage")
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
    const { t } = await start("fn main() {\n    let x = bad;\n}\n")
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

describe("terminal", () => {
  // /bin/sh with a fixed prompt, HOME in a temp folder and no startup file.
  const home = mkdtempSync(join(tmpdir(), "vstui-term-home-"))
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
    await shows(t, "Press Enter to rename")
    for (let i = 0; i < 2; i++) t.mockInput.pressBackspace()
    await t.mockInput.typeText("build")
    t.mockInput.pressEnter()
    await shows(t, "2: build")
  })
})
