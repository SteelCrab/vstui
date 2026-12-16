// End-to-end: the real server binary behind the real UI, on a test terminal.

import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { spawnServer, type ServerProcess } from "../src/rpc"
import { Workbench } from "../src/workbench"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

const FILES = {
  "a.rs": "fn main() {}\nlet x = 1;\n",
  "long.txt": Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n"),
  "notes.txt": "hello\n",
  "src/lib.rs": "pub fn f() {}\n",
}

type Env = { root: string; t: TestRendererSetup; wb: Workbench; server: ServerProcess; quits: number }
let env: Env | null = null

type Options = { size?: { width: number; height: number }; renderBeforeOpen?: boolean }

async function setup(open?: string, options: Options = {}): Promise<Env> {
  const dir = mkdtempSync(join(tmpdir(), "vstui-wb-"))
  for (const [name, content] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  const server = spawnServer(SERVER, dir, join(dir, "server.log"))
  const { root } = await server.client.call("initialize", {})
  const t = await createTestRenderer(options.size ?? { width: 90, height: 16 })
  if (options.renderBeforeOpen) {
    // Draw after the open request is built but before the server answers,
    // as a real terminal may.
    const call = server.client.call.bind(server.client)
    server.client.call = (async (method: string, params: never) => {
      if (method === "buffer/open") await t.renderOnce()
      return call(method as never, params)
    }) as typeof server.client.call
  }
  const e: Env = { root, t, server, quits: 0, wb: undefined as never }
  e.wb = new Workbench(t.renderer, server.client, root, { onQuit: () => void e.quits++ })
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

  test("Ctrl+B hides the sidebar", async () => {
    const { t } = await setup("a.rs")
    await shows(t, "EXPLORER")
    t.mockInput.pressKey("b", { ctrl: true })
    await until(t, (f) => !f.includes("EXPLORER"), "the sidebar hidden")
  })
})
