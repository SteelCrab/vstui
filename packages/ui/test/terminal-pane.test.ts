import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { PanelView } from "../src/panel"
import { RpcClient } from "../src/rpc"
import { TerminalPane } from "../src/terminal-pane"
import { TerminalUi } from "../src/terminal-ui"
import { color, theme } from "../src/theme"

let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
})

async function setup() {
  const t = await createTestRenderer({ width: 72, height: 16 })
  screen = t
  const calls: { method: string; params: unknown }[] = []
  const rpc = new RpcClient(line => {
    const { id, method, params } = JSON.parse(line)
    calls.push({ method, params })
    rpc.receive(JSON.stringify({ id, result: null }) + "\n")
  })
  const queued: Promise<void>[] = []
  const terminal = new TerminalUi(rpc, { run: task => queued.push(task()), flash: () => {}, removed: () => {} })
  const clicks: (number | undefined)[] = []
  const pane = (id: number, name: string, left: number, top: number, width: number, height: number) => {
    const entry = terminal.model.add(id, name, false)
    entry.screen.cols = width
    entry.screen.lines = [[{ text: name, fg: 1, style: 1 }], [{ text: "$  hello" }]]
    entry.screen.cursor = { row: 1, col: 3, visible: true }
    const slot = new TerminalPane(t.renderer, terminal, id => {
      clicks.push(id)
      if (id !== undefined) terminal.select(id)
    })
    slot.view = entry
    slot.left = left
    slot.top = top
    slot.width = width
    slot.height = height
    t.renderer.root.add(slot)
    return slot
  }
  const first = pane(1, "left shell", 3, 1, 24, 5)
  const second = pane(2, "right shell", 30, 2, 36, 7)
  const render = async () => {
    await t.renderOnce()
    await Promise.resolve()
    await Promise.all(queued.splice(0))
    return t.captureCharFrame().split("\n")
  }
  return { t, first, second, terminal, calls, clicks, render }
}

test("independent screens keep ANSI colors and only the focused split places the terminal cursor", async () => {
  const { t, first, second, terminal, calls, render } = await setup()
  first.hasFocus = true
  const rows = await render()
  expect(rows[1]?.slice(3)).toStartWith("left shell")
  expect(rows[2]?.slice(30)).toStartWith("right shell")
  expect(t.captureSpans().cursor).toEqual([7, 3])
  const red = t.captureSpans().lines[1]!.spans.find(span => span.text.includes("left shell"))
  expect(red?.fg.equals(color(theme.ansiBrightRed))).toBe(true)
  expect(terminal.model.current()?.id).toBe(2)
  expect(calls).toEqual([
    { method: "terminal/resize", params: { id: 1, cols: 24, rows: 5 } },
    { method: "terminal/resize", params: { id: 2, cols: 36, rows: 7 } },
  ])
  first.hasFocus = false
  second.hasFocus = true
  await render()
  expect(t.captureSpans().cursor).toEqual([34, 4])
  expect(calls).toHaveLength(2)
  first.width = 20
  await render()
  expect(calls.slice(2)).toEqual([{ method: "terminal/resize", params: { id: 1, cols: 20, rows: 5 } }])
})

test("wheel and mouse reports target the hovered session in pane coordinates while key and paste follow focus", async () => {
  const { t, first, second, terminal, calls, clicks, render } = await setup()
  first.view!.screen.modes = { ...first.view!.screen.modes, mouse: true, mouseSgr: true, bracketedPaste: true }
  await render()
  calls.length = 0
  await t.mockMouse.scroll(first.x + 5, first.y + 1, "up")
  expect(terminal.model.current()?.id).toBe(2)
  await terminal.send("right")
  await t.mockMouse.click(first.x + 1, first.y)
  await terminal.paste("left")
  await t.mockMouse.scroll(second.x + 1, second.y, "down")
  await terminal.key({ name: "x", sequence: "x", ctrl: false, shift: false, meta: false, option: false })
  expect(clicks).toEqual([1])
  expect(calls).toEqual([
    { method: "terminal/input", params: { id: 1, data: "\x1b[<64;6;2M" } },
    { method: "terminal/input", params: { id: 2, data: "right" } },
    { method: "terminal/input", params: { id: 1, data: "\x1b[200~left\x1b[201~" } },
    { method: "terminal/scroll", params: { id: 2, lines: 3 } },
    { method: "terminal/input", params: { id: 1, data: "x" } },
  ])
})

test("a split owns its selection, including when a drag ends outside its right edge", async () => {
  const { t, first, second, terminal, calls, render } = await setup()
  await render()
  calls.length = 0
  await t.mockMouse.drag(first.x + 3, first.y + 1, second.x + 4, first.y + 1)
  expect(terminal.model.current()).toBe(first.view)
  terminal.select(second.view!.id)
  expect(terminal.takeSelection()).toBeUndefined()
  terminal.select(first.view!.id)
  expect(terminal.takeSelection()).toBe("hello")
  expect(calls).toEqual([])
})

test("mouse mode requires Shift to select locally, and Escape, paste and scrolling clear the selection", async () => {
  const { t, first, terminal, calls, render } = await setup()
  const s = first.view!.screen
  s.modes = { ...s.modes, mouse: true, mouseSgr: true, bracketedPaste: true }
  await render()
  calls.length = 0
  const drag = (shift: boolean) => t.mockMouse.drag(first.x, first.y, first.x + 3, first.y, 0, { modifiers: { shift } })
  await drag(false)
  expect(terminal.takeSelection()).toBeUndefined()
  await drag(true)
  expect(s.selected(0)?.value).toBe("left")
  await terminal.key({ name: "escape", sequence: "\x1b", ctrl: false, shift: false, meta: false, option: false })
  expect(terminal.takeSelection()).toBeUndefined()
  expect(calls).toEqual([])
  await drag(true)
  await terminal.paste("한글")
  expect(terminal.takeSelection()).toBeUndefined()
  await drag(true)
  await t.mockMouse.scroll(first.x + 1, first.y, "up")
  expect(terminal.takeSelection()).toBeUndefined()
  expect(calls).toEqual([
    { method: "terminal/input", params: { id: 1, data: "\x1b[200~한글\x1b[201~" } },
    { method: "terminal/input", params: { id: 1, data: "\x1b[<64;2;1M" } },
  ])
})

test("returning a split to an unchanged panel restores the panel size without resizing its neighbor", async () => {
  const { t, first, calls, terminal, render } = await setup()
  const panel = new PanelView(t.renderer, { click() {}, close() {}, select() {}, scroll() {}, action() {} })
  panel.tabs = [terminal.content]
  panel.position = "absolute"
  panel.top = 10
  panel.height = 6
  panel.visible = true
  t.renderer.root.add(panel)
  // The last server frame may still be from the panel before the split.
  first.view!.screen.cols = 72
  first.view!.screen.lines.length = 5
  first.view!.screen.lines.fill([], 2)
  await render()
  expect(calls).toHaveLength(2)
  first.visible = false
  await render()
  expect(calls.slice(2)).toEqual([{ method: "terminal/resize", params: { id: 1, cols: 72, rows: 5 } }])
  first.visible = true
  await render()
  expect(calls.slice(3)).toEqual([{ method: "terminal/resize", params: { id: 1, cols: 24, rows: 5 } }])
})

test("empty and exited panes wait for a click, and stale resizes cannot switch or start a shell", async () => {
  const { first, second, t, calls, clicks, terminal, render } = await setup()
  terminal.resizePane(first.view!, 25, 9)
  first.view = undefined
  second.view!.exited = true
  const rows = await render()
  expect(rows[first.y + 2]).toContain(">_  Terminal  ↵")
  expect(rows[second.y + 3]).toContain(">_  Terminal  ↵")
  expect(clicks).toEqual([])
  await t.mockMouse.click(first.x + 6, first.y + 2)
  await t.mockMouse.click(second.x + 5, second.y + 3)
  expect(clicks).toEqual([undefined, undefined])
  expect(calls).toEqual([])
})

test("a wide glyph under an inactive cursor never overwrites the cell outside a narrow split", async () => {
  const { first, render } = await setup()
  first.width = 4
  first.view!.screen.lines = [[{ text: "abc가" }]]
  first.view!.screen.cursor = { row: 0, col: 3, visible: true }
  const rows = await render()
  expect(rows[first.y]?.slice(first.x, first.x + 5)).toBe("abc  ")
})
