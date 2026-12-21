import { afterEach, expect, test } from "bun:test"
import { ImageRenderable, TextAttributes, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { t } from "../src/l10n"
import { applyTheme, color, currentTheme } from "../src/theme"
import { spawnServer, type RpcClient, type ServerProcess } from "../src/rpc"
import { filePreview } from "../src/workspace-file-preview"
import type { InlinePicture } from "../src/chat-artwork"
import { PreviewView } from "../src/markdown-preview"
import { WorkspaceMarkdown } from "../src/workspace-markdown"
import { readerColors } from "../src/workspace-markdown-reader"
import { tempDir } from "./temp"

let server: ServerProcess | undefined
let ui: TestRendererSetup | undefined
afterEach(async () => {
  await ui?.dispose()
  await server?.stop()
  server = ui = undefined
})

async function setup(copyImage?: (picture: InlinePicture) => void) {
  const dir = tempDir("vstui-md-")
  const file = join(dir, "README.md")
  writeFileSync(file, "\uFEFF# Title\r\n\r\n**Body**\r\n")
  writeFileSync(join(dir, "other.rs"), "fn main() {}")
  mkdirSync(join(dir, "docs"))
  writeFileSync(join(dir, "docs", "Guide.MD"), "# Guide\n")
  const home = tempDir("vstui-md-home-")
  server = spawnServer(join(import.meta.dir, "../../../target/debug/vstui-server"), dir, join(home, "server.log"), {
    VSTUI_CONFIG_DIR: home, HOME: home,
  })
  const rpc = server.client
  const { root } = await rpc.call("initialize", {})
  const screen = ui = await createTestRenderer({ width: 88, height: 18 })
  const modal = new WorkspaceMarkdown(screen.renderer, rpc, root, () => {}, true, copyImage)
  screen.renderer.root.add(modal)
  modal.place(2, 1, 84, 16)
  const key = (name: string, ctrl = false) => modal.key({ name, sequence: name, ctrl, meta: false, shift: false, option: false })
  async function render() {
    await screen.renderOnce()
    await screen.renderOnce()
    return screen.captureCharFrame()
  }
  async function click(label: string) {
    const row = (await render()).split("\n")[modal.y + 1]!
    expect(row).toContain(label)
    await screen.mockMouse.click(Bun.stringWidth(row.slice(0, row.indexOf(label))), modal.y + 1)
  }
  return { modal, file: join(root, "README.md"), root, key, render, screen, click }
}

test("click to edit, preview, save and close a Markdown file, preserving BOM and CRLF", async () => {
  const { modal, file, click, render, key, screen } = await setup()
  await modal.open("README.md")
  expect(await render()).toContain("Title")
  expect(await render()).not.toContain("**Body**")
  await click(t("Edit"))
  expect(await render()).toContain("**Body**")
  screen.renderer.keyInput.on("keypress", k => { void modal.key(k) })
  await key("a", true)
  modal.paste("# Hello\n\n**draft**")
  await screen.mockInput.pressKey("x")
  expect(await render()).toContain("**draft**x")
  expect(modal.dirty).toBe(true)
  await click(t("Open Preview"))
  expect(await render()).toContain("Hello")
  expect(await render()).not.toContain("**draft**")
  await click(t("Save"))
  for (let i = 0; i < 50 && modal.dirty; i++) await Bun.sleep(10)
  expect(modal.dirty).toBe(false)
  expect(readFileSync(file, "utf8")).toBe("\uFEFF# Hello\r\n\r\n**draft**x")
  await click("×")
  expect(modal.visible).toBe(false)
})

test("filter the workspace to Markdown documents and create a nested draft on the first save", async () => {
  const { modal, root, key, render } = await setup()
  let pick!: (i: number) => Promise<void>
  let input!: (value: string) => Promise<void>
  const labels: string[] = []
  await modal.pick({
    pick: (_, items, accept) => { labels.push(...items.map(item => item.label)); pick = accept },
    input: (_, accept) => { input = accept },
  })
  expect(labels[0]).toContain("+")
  expect(labels.slice(1).sort()).toEqual(["README.md", "docs/Guide.MD"])
  await pick(0)
  await input("notes/today")
  expect(modal.fileName).toBe("notes/today.md")
  await render()
  const file = join(root, modal.fileName)
  expect(existsSync(file)).toBe(false)
  modal.paste("# Today\n\nNotes")
  await key("s", true)
  expect(readFileSync(file, "utf8")).toBe("# Today\n\nNotes")
  modal.close()
  await pick(labels.indexOf("docs/Guide.MD"))
  expect(await render()).toContain("Guide")
})

test("reject overwrite on an external change or deletion and retain the editable draft through cancel", async () => {
  const { modal, file, key, click, render } = await setup()
  await modal.open(file)
  await key("e")
  modal.paste("pending ")
  writeFileSync(file, "External edit")
  expect(await modal.save()).toBe(false)
  expect(readFileSync(file, "utf8")).toBe("External edit")
  expect(await render()).toContain("pending")
  await key("escape")
  await click(t("Cancel"))
  expect(modal.dirty).toBe(true)
  unlinkSync(file)
  await key("escape")
  await key("return")
  expect(modal.dirty).toBe(true)
  expect(existsSync(file)).toBe(false)
  await click("×")
  await click(t("Don't Save"))
  expect(modal.visible).toBe(false)
})

test("do not replace a newly created file, switch away from a draft or lose it on write failure", async () => {
  const { modal, root, key, render } = await setup()
  await modal.open("new.md", true)
  modal.paste("draft")
  writeFileSync(join(root, "new.md"), "outside")
  await modal.open("README.md")
  expect(modal.fileName).toBe("new.md")
  expect(await modal.save()).toBe(false)
  expect(readFileSync(join(root, "new.md"), "utf8")).toBe("outside")
  await server!.stop()
  server = undefined
  await key("s", true)
  expect(modal.dirty).toBe(true)
  expect(await render()).toContain("draft")
})

test("block unsafe paths, symlinks, non-Markdown and unreadable content", async () => {
  const { modal, file, root } = await setup()
  writeFileSync(join(root, "binary.md"), Buffer.from([0, 255]))
  writeFileSync(join(root, "large.md"), Buffer.alloc(2 * 1024 * 1024 + 1))
  symlinkSync(file, join(root, "link.md"))
  symlinkSync(join(root, "docs"), join(root, "alias"))
  for (const name of ["link.md", "alias/Guide.MD", "missing.md", "binary.md", "large.md", "other.rs"]) {
    await expect(modal.open(name)).rejects.toThrow()
  }
  await expect(modal.open("../outside.md", true)).rejects.toThrow()
  await expect(modal.open("README.md", true)).rejects.toThrow()
  expect(modal.visible).toBe(false)
})

test("only the matching close confirmation can quit the workspace", async () => {
  const { modal, file, key, click } = await setup()
  let exits = 0
  const quit = () => { exits++ }
  await modal.open(file)
  await key("e")
  modal.paste("one")
  modal.close(quit)
  await key("escape")
  modal.close()
  await key("return")
  expect(exits).toBe(0)
  expect(modal.visible).toBe(false)
  await modal.open(file)
  await key("e")
  modal.paste("two")
  modal.close(quit)
  await click(t("Cancel"))
  modal.close()
  await click(t("Don't Save"))
  expect(exits).toBe(0)
  await modal.open(file)
  await key("e")
  modal.paste("three")
  modal.close(quit)
  await key("return")
  expect(exits).toBe(1)
  expect(readFileSync(file, "utf8")).toContain("three")
  await modal.open(file)
  await key("e")
  modal.paste("four")
  modal.close(quit)
  await click(t("Don't Save"))
  expect(exits).toBe(2)
  expect(readFileSync(file, "utf8")).not.toContain("four")
})

test("a failed save cancels the pending quit, even if the user later discards the draft", async () => {
  const { modal, file, key } = await setup()
  let exits = 0
  await modal.open(file)
  await key("e")
  modal.paste("draft")
  writeFileSync(file, "changed")
  modal.close(() => { exits++ })
  await key("return")
  expect(modal.dirty).toBe(true)
  modal.close()
  await key("right")
  await key("return")
  expect(modal.visible).toBe(false)
  expect(exits).toBe(0)
})

test("fast typing while a save is pending stays in the draft, without double paste or premature quit", async () => {
  const { modal, file, key, screen, render } = await setup()
  let exits = 0
  screen.renderer.keyInput.on("paste", event => modal.paste(new TextDecoder().decode(event.bytes)))
  await modal.open(file)
  await key("e")
  await render()
  await key("a", true)
  await screen.mockInput.pasteBracketedText("한글")
  modal.close(() => { exits++ })
  const pending = key("return")
  modal.paste(" 초안")
  await pending
  expect(modal.dirty).toBe(true)
  expect(exits).toBe(0)
  expect(readFileSync(file, "utf8")).toBe("\uFEFF한글")
  await key("p", true)
  await key("e")
  await key("x")
  expect(await modal.save()).toBe(true)
  expect(readFileSync(file, "utf8")).toBe("\uFEFF한글 초안x")
})

test("long Markdown lines wrap in a centered column and both views reflow when the window shrinks", async () => {
  const { modal, file, key, render, screen } = await setup()
  screen.resize(181, 30)
  modal.place(0, 0, 181, 30)
  writeFileSync(file, "Opening " + "example ".repeat(40) + "last.")
  await modal.open(file)
  for (const view of ["preview", "edit"]) {
    if (view === "edit") await key("e")
    const lines = (await render()).split("\n").slice(4).filter(line => line.trim())
    expect(lines[0]!.indexOf("Opening")).toBe(42)
    expect(lines.length).toBeGreaterThan(3)
    expect(lines.at(-1)).toContain("last.")
    expect(lines.every(line => !line.slice(138).trim())).toBe(true)
  }
  screen.resize(37, 20)
  modal.place(0, 0, 37, 20)
  await key("p", true)
  const narrow = (await render()).split("\n")
  expect(narrow[1]).toContain("✎")
  expect(narrow[4]!.indexOf("Opening")).toBe(2)
  expect(narrow[4]!.trimEnd().length).toBeLessThanOrEqual(35)
  await screen.mockMouse.click(narrow[1]!.indexOf("✎"), 1)
  modal.paste("edit ")
  expect(await render()).toContain("edit Opening")
})

test("the outline jumps by heading identity and never discards the current draft", async () => {
  const { modal, file, key, render, click, screen } = await setup()
  const paragraph = "paragraph\n\n".repeat(8)
  writeFileSync(file, "# Read\n\n" + paragraph + "## Chapter\n\nFirst section\n\n" + paragraph + "## Chapter\n\nSecond section\n\n" + paragraph)
  await modal.open(file)
  await click(t("Outline"))
  const headings = (await render()).split("\n")
  const chapters = headings.flatMap((line, i) => line.includes("Chapter") ? [i] : [])
  expect(chapters).toHaveLength(2)
  await screen.mockMouse.click(headings[chapters[1]!]!.indexOf("Chapter"), chapters[1]!)
  expect(await render()).toContain("Second section")
  await key("o", true)
  await key("up")
  await key("return")
  expect(await render()).toContain("First section")
  await key("e")
  modal.paste("# New heading\n\n")
  await key("p", true)
  await key("o", true)
  expect(await render()).toContain("New heading")
  await key("escape")
  expect(modal.visible).toBe(true)
  expect(modal.dirty).toBe(true)
  expect(await render()).not.toContain(t("Don't Save"))
  await key("o", true)
  await key("home")
  await key("return")
  expect(await render()).toContain("Read")
  expect(await render()).not.toContain("First section")
})

test("workspace code, quotes, headings and links use workspace colors and keep fragment navigation", async () => {
  const { modal, file, render, key, screen } = await setup()
  const original = currentTheme()
  const workspace = { ...original.workspace, accent: "#7344a2", "chat.background": "#fcf9ff", "chat.foreground": "#30253e",
    "sidebar.background": "#f2ecfa", "composer.background": "#f0eaf7" }
  applyTheme({ ...original, type: "light", workspace })
  try {
    writeFileSync(file, "# Intro\n\n[Jump](#destination) and `inline`\n\n> Quote text\n\n```ts\nlet code\n```\n\n" + "Filler\n\n".repeat(8) + "## Destination\n")
    await modal.open(file)
    await render()
    const spans = screen.captureSpans().lines.flatMap(line => line.spans)
    const span = (name: string) => spans.find(s => s.text.includes(name))!
    expect(span("Intro").fg.equals(color(workspace["chat.foreground"]))).toBe(true)
    expect(span("Jump").fg.equals(color(workspace.accent))).toBe(true)
    expect(span("Jump").bg.equals(color(workspace["chat.background"]))).toBe(true)
    expect(span("inline").bg.equals(color(workspace["composer.background"]))).toBe(true)
    expect(span("let code").bg.equals(color(workspace["composer.background"]))).toBe(true)
    expect(span("Quote text").bg.equals(color(workspace["sidebar.background"]))).toBe(true)
    await key("tab")
    await key("return")
    expect(await render()).toContain("Destination")
  } finally {
    applyTheme(original)
  }
})

/** Image layers that show a picture now. */
const pictures = (node: Renderable): ImageRenderable[] => node.getChildren().flatMap(child =>
  !child.visible ? [] : child instanceof ImageRenderable ? child.source ? [child] : [] : pictures(child as Renderable))

test("the reader counts checklist progress, checks a task into the draft and saves it", async () => {
  const { modal, file, render, click, screen } = await setup()
  screen.resize(120, 18)
  modal.place(0, 0, 120, 18)
  writeFileSync(file, "# Plan\n\n- [x] First\n- [ ] Second\n- [ ] Third\n")
  await modal.open(file)
  let rows = (await render()).split("\n")
  expect(rows[modal.y + 1]).toContain(`${t("Tasks")} 1/3`)
  expect(rows[modal.y + 1]).not.toContain(t("Save"))
  expect(rows.find(row => row.includes("First"))).toContain("[✓] First")
  const second = rows.findIndex(row => row.includes("Second"))
  expect(rows[second]).toContain("[ ] Second")
  await screen.mockMouse.click(rows[second]!.indexOf("[ ]") + 1, second)
  rows = (await render()).split("\n")
  expect(modal.dirty).toBe(true)
  expect(rows[modal.y + 1]).toContain(`${t("Tasks")} 2/3`)
  expect(rows[second]).toContain("[✓] Second")
  await click(t("Save"))
  for (let i = 0; i < 50 && modal.dirty; i++) await Bun.sleep(10)
  expect(readFileSync(file, "utf8")).toBe("# Plan\n\n- [x] First\n- [x] Second\n- [ ] Third\n")
})

test("a wide reader keeps task progress and the outline beside the document", async () => {
  const { modal, file, key, render, click, screen } = await setup()
  screen.resize(181, 30)
  modal.place(0, 0, 181, 30)
  const filler = "Filler line\n\n".repeat(12)
  writeFileSync(file, "# Plan\n\n" + filler + "## Build\n\n- [x] Parse\n- [ ] Print\n\n" + filler + "## Ship\n\n- [x] Tag\n\nShip body\n\n" + filler)
  await modal.open(file)
  const panel = (row: string | undefined) => row?.slice(140) ?? ""
  let rows = (await render()).split("\n")
  expect(rows.some(row => panel(row).includes(t("Tasks")) && panel(row).includes("2/3"))).toBe(true)
  expect(panel(rows.find(row => panel(row).includes("Plan")))).toContain("▎")
  const build = rows.findIndex(row => panel(row).includes("Build"))
  expect(panel(rows[build])).toContain("1/2")
  expect(panel(rows.find(row => panel(row).includes("Ship")))).toContain("✓")
  expect(rows.slice(4).every(row => !row.slice(41, 138).includes(t("Outline")))).toBe(true)
  await screen.mockMouse.click(rows[build]!.indexOf("Build"), build)
  rows = (await render()).split("\n")
  expect(rows[4]).toContain("Build")
  expect(panel(rows.find(row => panel(row).includes("Build")))).toContain("▎")
  // The keyboard moves through the panel while the document stays in view.
  await key("o", true)
  await key("down")
  expect(await render()).toContain("Filler line")
  await key("return")
  rows = (await render()).split("\n")
  expect(rows[4]).toContain("Ship")
  await click(t("Outline"))
  rows = (await render()).split("\n")
  expect(rows.some(row => panel(row).includes(t("Tasks")))).toBe(false)
  expect(rows[4]).toContain("Ship")
})

test("Kitty draws checkboxes and the progress header as pictures; their cells stay click targets", async () => {
  const { modal, file, render, screen } = await setup()
  screen.resize(181, 30)
  modal.place(0, 0, 181, 30)
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  writeFileSync(file, "# Plan\n\n- [x] Parse\n- [ ] Print\n")
  await modal.open(file)
  await render()
  await render()
  const boxes = pictures(modal).filter(image => image.width === 3 && image.height === 1)
  expect(boxes).toHaveLength(2)
  expect(pictures(modal).find(image => image.x > 140)?.height).toBe(4)
  await screen.mockMouse.click(boxes[1]!.x + 1, boxes[1]!.y)
  await render()
  expect(modal.dirty).toBe(true)
})

test("the draft colors Markdown headings, markers, finished tasks and code", async () => {
  const { modal, file, render, key, screen } = await setup()
  writeFileSync(file, "# Title\n\n- [x] Finished\n- [ ] Open `code`\n")
  await modal.open(file)
  await key("e")
  await render()
  const spans = screen.captureSpans().lines.flatMap(line => line.spans)
  const span = (name: string) => spans.find(s => s.text.trim() === name)!
  const c = readerColors()
  expect(span("#").fg.equals(c.accent)).toBe(true)
  expect(span("Title").attributes & TextAttributes.BOLD).toBeTruthy()
  expect(span("Finished").fg.equals(c.dim)).toBe(true)
  expect(span("Open").fg.equals(c.fg)).toBe(true)
  expect(span("`code`").fg.equals(c.fg)).toBe(false)
})

test("Kitty displays a cached toolbar and heading layers and clicking icons switches to a live text editor", async () => {
  const { modal, file, render, screen } = await setup()
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  writeFileSync(file, "# Main title\n\nContent\n\n## Section\n\nBody")
  await modal.open(file)
  const layers = (node: Renderable): ImageRenderable[] => node.getChildren().flatMap(child =>
    !child.visible ? [] : child instanceof ImageRenderable ? child.source ? [child] : [] : layers(child as Renderable))
  await render()
  await render()
  const [toolbar, title, subtitle] = layers(modal)
  expect(toolbar).toBeDefined()
  expect([toolbar!.x, toolbar!.y, toolbar!.width, toolbar!.height]).toEqual([2, 1, 84, 3])
  expect([title!.x, title!.y, title!.height]).toEqual([4, 5, 2])
  expect(subtitle!.height).toBe(2)
  const source = toolbar!.source
  const heading = title!.source
  await render()
  expect(toolbar!.source).toBe(source)
  expect(title!.source).toBe(heading)
  // Without unsaved changes the reader has no Save button: Edit is left of close.
  await screen.mockMouse.click(modal.x + modal.width - 10, modal.y + 1)
  expect(await render()).toContain("# Main title")
  expect(layers(modal)).toHaveLength(1)
  setRendererCapabilities(screen.renderer, { kitty_graphics: false })
  expect(await render()).toContain(t("Open Preview"))
  expect(layers(modal)).toHaveLength(0)
})

test("chat source links scroll to one-based lines after soft wrapping and remain read-only", async () => {
  const { modal, root, key, render, screen, click } = await setup()
  const path = join(root, "example.ts")
  const body = "/*" + "long ".repeat(120) + "*/\n" + Array.from({ length: 80 }, (_, i) => "const n" + (i + 2) + " = 1").join("\n")
  writeFileSync(path, body)
  await modal.openFile(path, 42)
  const frame = await render()
  expect(frame).toContain(t("Read Only"))
  expect(frame).not.toContain(t("Edit"))
  expect(frame.split("\n")[5]).toContain("const n42 = 1")
  await key("end")
  expect(await render()).toContain("const n81")
  await key("home")
  expect(await render()).toContain("/*long ")
  await key("pagedown")
  expect(await render()).not.toContain("/*long ")
  await key("e")
  await key("p", true)
  await screen.mockMouse.click(15, 7)
  await screen.mockMouse.click(15, 7)
  modal.paste("changed")
  await key("s", true)
  expect(await modal.save()).toBe(false)
  expect(modal.dirty).toBe(false)
  expect(readFileSync(path, "utf8")).toBe(body)
  await click("×")
  expect(modal.visible).toBe(false)
  await modal.openFile("README.md")
  await click(t("Edit"))
  modal.paste("draft ")
  await modal.openFile(path)
  expect(modal.fileName).toBe("README.md")
  expect(await render()).toContain("draft # Title")
})

test("chat file previews reject traversal, symlinks and oversized files before reading content", async () => {
  const { modal, root } = await setup()
  writeFileSync(join(root, "large.txt"), Buffer.alloc(2 * 1024 * 1024 + 1))
  writeFileSync(join(root, "large.png"), Buffer.alloc(5 * 1024 * 1024 + 1))
  symlinkSync(join(root, "other.rs"), join(root, "link.rs"))
  symlinkSync(join(root, "docs"), join(root, "other"))
  for (const name of ["../outside.rs", "../outside.svg", "docs/../other.rs", "bad\nfile.txt", "other/foo.svg", "link.rs", "docs", "missing.svg"]) {
    await expect(modal.openFile(name)).rejects.toThrow()
  }
  await expect(modal.openFile("large.txt")).rejects.toThrow("2 MB")
  await expect(modal.openFile("large.png")).rejects.toThrow("5 MB")
  expect(modal.visible).toBe(false)
})

test("unsafe bytes never reach terminal cells and unsupported images fall back to SVG source or a notice", async () => {
  const { modal, root, render } = await setup()
  for (const bytes of [Buffer.from("secret\u001b[31m"), Buffer.from([0, 255])]) {
    writeFileSync(join(root, "data.bin"), bytes)
    await modal.openFile("data.bin")
    expect(await render()).toContain(t("Cannot preview binary files."))
    expect(await render()).not.toContain("secret")
  }
  writeFileSync(join(root, "invalid.png"), "not an image")
  await modal.openFile("invalid.png")
  expect(await render()).toContain(t("Image preview unavailable."))
  writeFileSync(join(root, "logo.SVG"), '<svg width="42" height="12"></svg>')
  await modal.openFile("logo.SVG")
  const svg = await render()
  expect(svg).toContain('<svg width="42"')
  expect(svg).toContain(t("Image preview unavailable."))
  expect(svg).not.toContain(t("Open Preview"))
})

test("Kitty displays static images, toggles SVG source and releases the previous image", async () => {
  const { modal, root, render, key, screen } = await setup()
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#aaddff"/></svg>'
  writeFileSync(join(root, "logo.svg"), svg)
  await modal.openFile("logo.svg")
  const artwork = () => modal.getChildren().flatMap(child => (child as Renderable).getChildren())
    .find((node): node is ImageRenderable => node instanceof ImageRenderable && node.visible && !!node.source)
  expect(await render()).not.toContain("<svg")
  const first = artwork()!
  expect(first?.source).toBeDefined()
  expect(first.fit).toBe("fit")
  expect(first.y).toBeGreaterThan(modal.y + 2)
  await key("p", true)
  expect(await render()).toContain("<svg")
  expect(artwork()).toBeUndefined()
  await key("p", true)
  expect(await render()).not.toContain("<svg")
  expect(artwork()).toBe(first)
  writeFileSync(join(root, "one.gif"), Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"))
  await modal.openFile("one.gif")
  await render()
  expect(first.isDestroyed).toBe(true)
  const gif = artwork()!
  expect(gif?.image?.width).toBe(1)
  await key("p", true)
  expect(artwork()).toBe(gif)
  await key("escape")
  expect(gif.isDestroyed).toBe(true)
  expect(modal.visible).toBe(false)
})

test("a slow remote response cannot replace a newer file or reopen a dismissed preview", async () => {
  const screen = ui = await createTestRenderer({ width: 100, height: 18 })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const calls: string[] = []
  const rpc = { call: async (method: string, { path }: { path: string }) => {
    calls.push(method + " " + path)
    const source = path.endsWith("slow.rs") ? "older response" : "remote file contents"
    if (method === "fs/stat") return { isFile: true, size: Buffer.byteLength(source), isSymlink: false }
    if (method !== "fs/readFile") throw new Error(method)
    if (path.endsWith("slow.rs")) await gate
    return { data: Buffer.from(source).toString("base64") }
  } } as Pick<RpcClient, "call">
  const modal = new WorkspaceMarkdown(screen.renderer, rpc, "/remote-only", () => {})
  screen.renderer.root.add(modal)
  modal.place(0, 0, 100, 18)
  const earlier = modal.openFile("slow.rs")
  await modal.openFile("latest.txt")
  await screen.renderOnce()
  expect(screen.captureCharFrame()).toContain("remote file contents")
  expect(calls).toContain("fs/readFile /remote-only/latest.txt")
  expect(calls).toContain("fs/readFile /remote-only/slow.rs")
  modal.close()
  release()
  await earlier
  expect(modal.visible).toBe(false)
  expect(modal.fileName).toBe("")
})

test("inline SVG never gets a writable path, and unsafe artwork stays literal source", async () => {
  const copied: InlinePicture[] = []
  const { modal, key, render, root, screen } = await setup(picture => { copied.push(picture) })
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><circle cx="15" cy="15" r="6"/></svg>'
  await modal.openSvg(svg)
  expect(await render()).not.toContain("<svg")
  expect(modal.fileName).toBe(t("Preview {0}", "SVG"))
  await screen.mockMouse.click(modal.x + modal.width - 30, modal.y + 1)
  await modal.key({ name: "c", sequence: "c", super: true, ctrl: false, meta: false, shift: false, option: false })
  expect(copied).toEqual(Array(2).fill({ bytes: Buffer.from(svg), extension: ".svg" }))
  await key("p", true)
  expect(await render()).toContain("<svg")
  await key("c", true)
  expect(copied).toHaveLength(2)
  modal.paste("bad")
  await key("s", true)
  expect(await render()).not.toContain("bad")
  expect(existsSync(join(root, "inline.svg"))).toBe(false)
  await modal.openSvg('<svg><script>neverRun()</script></svg>')
  const unsafe = await render()
  expect(unsafe).toContain(t("Image preview unavailable."))
  expect(unsafe).toContain("<script>neverRun()</script>")
  await key("c", true)
  expect(copied).toHaveLength(2)
  await key("escape")
  expect(modal.visible).toBe(false)
})

test("the image viewer gives transparent artwork a neutral backing and preserves the drawn colors", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="12" height="12" fill="#102030"/></svg>'
  const preview = await filePreview("mark.svg", Buffer.from(svg), true)
  const image = preview.image
  if (!image) throw new Error("Missing SVG preview")
  try {
    const { data } = image.raw()
    expect([...data.slice(0, 4)]).toEqual([16, 32, 48, 255])
    expect(data[31 * 4 + 3]).toBe(255)
    expect(data[31 * 4]).not.toBe(data[30 * 4])
  } finally {
    image.dispose()
  }
})

function inlinePictures(modal: WorkspaceMarkdown) {
  const reader = modal.getChildren().find((child): child is PreviewView => child instanceof PreviewView)!
  return reader.getChildren().filter((node): node is ImageRenderable => node instanceof ImageRenderable && !!node.source && !!node.image)
}

async function waitForPicture(modal: WorkspaceMarkdown, render: () => Promise<string>, width: number) {
  for (let i = 0; i < 100; i++) {
    await render()
    const picture = inlinePictures(modal).find(node => node.image?.width === width)
    if (picture) return picture
    await Bun.sleep(5)
  }
  throw new Error("No inline picture of width " + width)
}

test("the README screenshot SVG appears inline on Kitty, including late capability detection and clipping", async () => {
  const { modal, render, screen, root, file, key } = await setup()
  const hero = "docs/images/workspace.svg"
  mkdirSync(join(root, "docs/images"))
  writeFileSync(join(root, hero), readFileSync(join(import.meta.dir, "../../..", hero)))
  writeFileSync(file, "# Product\n\n![screenshot](" + hero + ")\n\nEnd")
  await modal.open("README.md")
  expect(await render()).toContain("screenshot")
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const picture = await waitForPicture(modal, render, 1024)
  expect(picture.crop).not.toBeNull()
  expect(picture.y).toBeGreaterThan(modal.y + 3)
  expect(picture.y + picture.height).toBeLessThanOrEqual(modal.y + modal.height)
  await key("o", true)
  await render()
  expect(picture.source).toBeUndefined()
  await key("escape")
  expect(await waitForPicture(modal, render, 1024)).toBe(picture)
  await key("escape")
  expect(picture.source).toBeUndefined()
})

test("Markdown and HTML images resolve beside the document and under the workspace", async () => {
  const { modal, render, screen, root } = await setup()
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  writeFileSync(join(root, "one dot.gif"), Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"))
  writeFileSync(join(root, "docs/logo.svg"), '<svg width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')
  writeFileSync(join(root, "docs/Guide.MD"), '![dot](../one%20dot.gif)\n\n<p align="center"><img src="logo.svg" alt="icon"></p>')
  await modal.open("docs/Guide.MD")
  await waitForPicture(modal, render, 1)
  await waitForPicture(modal, render, 40)
  expect(await render()).not.toContain("[image:")
  await modal.open("README.md")
  await render()
  expect(inlinePictures(modal).some(node => node.image?.width === 40 || node.image?.width === 1)).toBe(false)
})

test("the workspace image loader never requests remote, escaped or symlinked images", async () => {
  const screen = ui = await createTestRenderer({ width: 88, height: 18 })
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const calls: string[] = []
  const source = "![remote](https://example.org/a.png)\n\n![remote](//example.org/b.svg)\n\n![outside](../c.png)\n\n![link](linked/d.png)"
  const rpc = { call: async (method: string, { path }: { path: string }) => {
    calls.push(method + " " + path)
    if (method === "fs/stat") return { isFile: path.endsWith("README.md"), isSymlink: path.endsWith("linked"), size: source.length }
    if (method === "fs/readFile") return { data: Buffer.from(source).toString("base64") }
    throw new Error(method)
  } } as Pick<RpcClient, "call">
  const modal = new WorkspaceMarkdown(screen.renderer, rpc, "/ws", () => {})
  screen.renderer.root.add(modal)
  modal.place(2, 1, 84, 16)
  await modal.open("README.md")
  await screen.renderOnce()
  await screen.renderOnce()
  expect(calls).toEqual(["fs/stat /ws/README.md", "fs/readFile /ws/README.md", "fs/stat /ws/linked"])
  expect(screen.captureCharFrame()).toContain("remote")
})

test("Side by Side edits the draft live, returns to the originating view and writes only on save", async () => {
  const { modal, file, render, click, key } = await setup()
  await modal.open(file)
  await click(t("Side by Side"))
  const split = (await render()).split("\n")
  expect(split[5]).toContain("# Title")
  expect(split[5]!.slice(44)).toContain("Title")
  await key("a", true)
  modal.paste("# Updated\n\n**본문**")
  expect(await render()).toContain("**본문**")
  for (let i = 0; i < 60 && !(await render()).split("\n").some(row => row.slice(44).includes("본문")); i++) await Bun.sleep(10)
  const rows = (await render()).split("\n")
  expect(rows.some(row => row.slice(44).includes("본문"))).toBe(true)
  expect(rows.some(row => row.slice(44).includes("**"))).toBe(false)
  expect(readFileSync(file, "utf8")).toContain("Title")
  await key("\\", true)
  expect(await render()).not.toContain("**본문**")
  await key("e")
  expect(await render()).toContain("**본문**")
  await key("\\", true)
  expect((await render()).split("\n")[5]!.slice(44)).toContain("Updated")
  await key("\\", true)
  expect((await render()).split("Updated")).toHaveLength(2)
  await key("s", true)
  expect(readFileSync(file, "utf8")).toBe("\uFEFF# Updated\r\n\r\n**본문**")
})

test("a split draft keeps inline Kitty images when stacked and drops stale images after edits", async () => {
  const { modal, file, root, render, key, screen } = await setup()
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  writeFileSync(join(root, "logo.svg"), '<svg width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')
  writeFileSync(file, "![logo](logo.svg)")
  await modal.open(file)
  const picture = await waitForPicture(modal, render, 40)
  const image = picture.source
  await key("\\", true)
  expect(await render()).toContain("![logo](logo.svg)")
  expect(picture.x).toBeGreaterThan(44)
  expect(picture.source).toBe(image)
  screen.resize(42, 20)
  modal.place(0, 0, 42, 20)
  expect((await render()).split("\n")[4]).toContain("![logo](logo.svg)")
  expect(picture.y).toBeGreaterThanOrEqual(11)
  expect(picture.source).toBe(image)
  await key("a", true)
  modal.paste("**Text**")
  for (let i = 0; i < 60 && picture.source; i++) {
    await Bun.sleep(10)
    await render()
  }
  expect(picture.source).toBeUndefined()
  expect(await render()).toContain("**Text**")
  await key("p", true)
  expect(await render()).not.toContain("**Text**")
  expect(readFileSync(file, "utf8")).toBe("![logo](logo.svg)")
})

test("Mermaid uses text before graphics are available and a Kitty click expands the diagram in place", async () => {
  const { modal, render, screen, file, key } = await setup()
  writeFileSync(file, "Intro\n\n```mermaid\ngraph LR\n A --> B\n```\n\nEnd")
  await modal.open("README.md")
  expect(await render()).toContain("►")
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const view = modal.getChildren().find((child): child is PreviewView => child instanceof PreviewView)!
  for (let i = 0; i < 100 && !inlinePictures(modal).length; i++) {
    await render()
    await Bun.sleep(5)
  }
  expect(await render()).not.toContain("A --> B")
  const picture = inlinePictures(modal)[0]!
  const initial = picture.width
  const source = picture.source
  expect(initial).toBeGreaterThan(1)
  await screen.mockMouse.click(picture.x + 1, picture.y + 1)
  expect(await render()).not.toContain("Intro")
  expect(view.zoomed).toBe(true)
  expect(picture.width).toBeGreaterThan(initial)
  expect(picture.source).toBe(source)
  await key("escape")
  expect(await render()).toContain("Intro")
  expect(picture.width).toBe(initial)
  expect(view.zoomed).toBe(false)
  await screen.mockMouse.click(picture.x + 1, picture.y + 1)
  await render()
  await screen.mockMouse.click(picture.x + 1, picture.y + 1)
  expect(await render()).toContain("Intro")
  expect(modal.dirty).toBe(false)
})
