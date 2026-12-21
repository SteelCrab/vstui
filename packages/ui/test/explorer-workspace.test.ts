// The Files panel: the Explorer beside the chat.

import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { ChangeKind, DirEntry } from "@vstui/protocol"
import { fileIcon } from "../src/file-icons"
import { FileTree } from "../src/file-tree"
import { activeGuide, ExplorerView } from "../src/panels"

let terminal: TestRendererSetup | undefined

afterEach(async () => {
  await terminal?.dispose()
  terminal = undefined
})

const dir = (path: string): DirEntry => ({ name: path.split("/").pop()!, path, isDir: true })
const file = (path: string): DirEntry => ({ name: path.split("/").pop()!, path, isDir: false })

const FOLDERS: Record<string, DirEntry[]> = {
  "/w": [dir("/w/src"), file("/w/README.md")],
  "/w/src": [dir("/w/src/deep"), file("/w/src/main.rs")],
  "/w/src/deep": [file("/w/src/deep/x.rs")],
}

type Options = { width?: number; height?: number; folders?: Record<string, DirEntry[]>; nerd?: boolean; load?: boolean }

async function setup(options: Options = {}) {
  const { width = 36, height = 20, folders = FOLDERS, nerd = true, load = true } = options
  const t = await createTestRenderer({ width, height })
  terminal = t
  const tree = new FileTree("/w", async (path) => folders[path] ?? [])
  if (load) await tree.load()
  const events: string[] = []
  const view = new ExplorerView(t.renderer, (index) => events.push(`row ${index}`), {
    outlineHeader: () => events.push("outline"),
    outlineMenu: () => events.push("outline menu"),
    outlineRow: () => events.push("outline row"),
    collapseAll: () => events.push("collapse all"),
  })
  view.workspace = true
  view.hasFocus = true
  view.nerd = nerd
  view.width = width
  view.tree = tree
  view.closeBrowser = () => events.push("close")
  view.decorations = new Map<string, ChangeKind>([["/w/src", "modified"], ["/w/src/main.rs", "modified"]])
  t.renderer.root.add(view)
  await t.renderOnce()
  const frame = () => t.captureCharFrame().split("\n")
  const row = (y: number) => frame()[y]!
  /** The text and background colors of the cell at `x`, `y`. */
  const cell = (x: number, y: number) => {
    let at = 0
    for (const span of t.captureSpans().lines[y]!.spans) {
      if (x < at + span.width) return { fg: span.fg.toInts().join(), bg: span.bg.toInts().join() }
      at += span.width
    }
    throw new Error(`no cell at ${x}, ${y}`)
  }
  const draw = async () => {
    view.requestRender()
    await t.renderOnce()
  }
  return { t, tree, view, events, frame, row, cell, draw }
}

test("the title is Files, with Collapse All and close, a line under it and no Outline", async () => {
  const { frame, row } = await setup()
  expect(row(1)).toContain("Files")
  expect(row(1)).toContain("×")
  expect(row(2)).toContain("────")
  const screen = frame().join("\n")
  expect(screen).not.toContain("EXPLORER")
  expect(screen).not.toContain("OUTLINE")
  expect(row(4)).toContain("▸")
  expect(row(4)).toContain("src")
  expect(row(5)).toContain("README.md")
})

test("rows show indent guides, folder arrows, icons and Git letters in one column", async () => {
  const { tree, row, draw } = await setup()
  await tree.activate() // src
  tree.move(1)
  await tree.activate() // src/deep
  await draw()
  const lines = [4, 5, 6, 7, 8].map(row)
  // Width 36 leaves a margin of two cells; the rows start after the bar's cell.
  const start = 3
  const icon = (name: string, isDir = false, open = false) => fileIcon(name, isDir, open, false).glyph
  expect(lines[0]!.slice(start)).toStartWith(`▾ ${icon("src", true, true)} src`)
  expect(lines[1]!.slice(start)).toStartWith(`│ ▾ ${icon("deep", true, true)} deep`)
  expect(lines[2]!.slice(start)).toStartWith(`│ │   ${icon("x.rs")} x.rs`)
  expect(lines[3]!.slice(start)).toStartWith(`│   ${icon("main.rs")} main.rs`)
  expect(lines[4]!.slice(start)).toStartWith(`  ${icon("README.md")} README.md`)
  // A folder holding changes has a dot, a changed file its letter, both in the last column.
  expect(lines[0]!.indexOf("•")).toBe(36 - 2 - 2)
  expect(lines[3]!.indexOf("M")).toBe(36 - 2 - 2)
  expect(lines[2]).not.toContain("M")
})

test("without a Nerd Font the names follow the arrows, with no icons", async () => {
  const { tree, row, draw } = await setup({ nerd: false })
  await tree.activate()
  await draw()
  expect(row(4)).toStartWith("  ▎▾ src")
  expect(row(6)).toStartWith("   │   main.rs")
})

test("the selected row has the accent bar; the guide beside it and its siblings is brighter", async () => {
  const { tree, row, cell, draw } = await setup()
  await tree.activate() // src
  tree.move(1)
  await tree.activate() // src/deep
  tree.move(2) // main.rs, under src
  await draw()
  expect(row(7)).toStartWith("  ▎│")
  expect(row(4)).not.toContain("▎")
  // x.rs: the guide of src (active) and the guide of deep (not).
  const src = row(6).indexOf("│")
  const deep = row(6).indexOf("│", src + 1)
  expect(cell(src, 6).fg).not.toBe(cell(deep, 6).fg)
  expect(cell(src, 7).fg).toBe(cell(src, 6).fg)
})

test("activeGuide follows the selection", async () => {
  const { tree } = await setup()
  expect(activeGuide(tree.rows(), 0)).toEqual({ level: -1, owner: -1 })
  await tree.activate() // src, open and selected: the guide of its files
  expect(activeGuide(tree.rows(), 0)).toEqual({ level: 0, owner: 0 })
  expect(activeGuide(tree.rows(), 2)).toEqual({ level: 0, owner: 0 })
  expect(activeGuide(tree.rows(), 3)).toEqual({ level: -1, owner: -1 })
  expect(activeGuide(tree.rows(), 9)).toEqual({ level: -1, owner: -1 })
})

test("clicks open rows, close the panel and collapse all folders", async () => {
  const { t, row, events } = await setup()
  await t.mockMouse.click(row(5).indexOf("README"), 5)
  await t.mockMouse.click(row(1).indexOf("×"), 1)
  await t.mockMouse.click(row(1).indexOf("×") - 3, 1)
  // The margins, the title and the rows below the list do nothing.
  await t.mockMouse.click(0, 5)
  await t.mockMouse.click(row(1).indexOf("Files"), 1)
  await t.mockMouse.click(5, 12)
  expect(events).toEqual(["row 1", "close", "collapse all"])
})

test("the pointer lights up the row under it", async () => {
  const { t, cell, draw } = await setup()
  const before = cell(10, 5).bg
  await t.mockMouse.moveTo(10, 5)
  await draw()
  const hovered = cell(10, 5).bg
  expect(hovered).not.toBe(before)
  expect(cell(10, 4).bg).not.toBe(hovered)
  await t.mockMouse.moveTo(0, 5)
  await draw()
  expect(cell(10, 5).bg).toBe(before)
})

test("the pointer lights up only the title button under it", async () => {
  const { t, row, cell, draw } = await setup()
  const close = row(1).indexOf("×")
  const collapse = close - 3
  const plain = cell(close, 1).bg
  await t.mockMouse.moveTo(close, 1)
  await draw()
  expect(cell(close, 1).bg).not.toBe(plain)
  expect(cell(collapse, 1).bg).toBe(plain)
})

test("an empty folder says so once it is listed", async () => {
  const empty = await setup({ folders: { "/w": [] } })
  expect(empty.frame().join("\n")).toContain("This folder is empty.")
  await terminal?.dispose()
  terminal = undefined
  const loading = await setup({ folders: { "/w": [] }, load: false })
  expect(loading.frame().join("\n")).not.toContain("This folder is empty.")
})

test("a long list shows a scroll thumb and follows the selection", async () => {
  const many = { "/w": Array.from({ length: 30 }, (_, i) => file(`/w/file${String(i).padStart(2, "0")}.txt`)) }
  const { tree, frame, draw } = await setup({ folders: many, height: 14 })
  const thumb = () => frame().flatMap((line, y) => (line.endsWith("▕") ? [y] : []))
  const top = thumb()
  expect(top.length).toBeGreaterThan(0)
  expect(top[0]).toBe(4)
  tree.select(29)
  await draw()
  expect(frame().join("\n")).toContain("file29.txt")
  expect(frame().join("\n")).not.toContain("file00.txt")
  expect(thumb().at(-1)).toBe(12)
})

test("a short window drops the blank rows and the line", async () => {
  const { row } = await setup({ height: 8 })
  expect(row(0)).toContain("Files")
  expect(row(1)).toContain("src")
  expect(row(2)).toContain("README.md")
})
