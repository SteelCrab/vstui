import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { PanelView } from "../src/panel"
import { TerminalContent, TerminalModel } from "../src/terminal"

let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
})

async function setup() {
  const t = await createTestRenderer({ width: 96, height: 10 })
  screen = t
  const model = new TerminalModel()
  const actions: string[] = []
  const view = new PanelView(t.renderer, {
    action: id => actions.push(id),
    close: () => actions.push("toggle"),
    click: () => actions.push("focus"),
    select: id => actions.push(id),
    scroll: () => actions.push("scroll"),
  })
  view.tabs = [new TerminalContent(model, { resize() {} })]
  view.sessionStrip = () => model.actions()
  view.visible = true
  view.position = "absolute"
  view.left = 4
  view.top = 2
  t.renderer.root.add(view)
  const header = async (width = 80, height = 1) => {
    view.width = width
    view.height = height
    view.requestRender()
    await t.renderOnce()
    return t.captureCharFrame().split("\n")[view.y]!.slice(view.x).trimEnd()
  }
  const click = (row: string, label: string) => {
    const at = row.lastIndexOf(label)
    expect(at).toBeGreaterThanOrEqual(0)
    return t.mockMouse.click(view.x + Bun.stringWidth(row.slice(0, at)), view.y)
  }
  return { t, view, model, actions, header, click }
}

test("an empty chat terminal strip only starts a shell on a click on the title or plus", async () => {
  const { t, view, model, actions, header, click } = await setup()
  model.add(12, "sh", false)
  const live = await header()
  model.remove(12)
  const empty = await header()
  expect(empty.trim()).toBe(">_ Terminal  +")
  await t.mockMouse.scroll(view.x + 1, view.y, "down")
  await t.mockMouse.click(view.x + 1, view.y, 2)
  await click(live, "▾")
  await click(live, "▴")
  expect(actions).toEqual([])
  await click(empty, "Terminal")
  await click(empty, "+")
  await click(await header(5), "+")
  await click(await header(1), "+")
  expect(actions).toEqual(["new", "new", "new", "new"])
})

test("the new shell button follows the last named tab and moves with it when collapsed or resized", async () => {
  const { t, view, model, actions, header, click } = await setup()
  model.add(31, "sh", false)
  model.add(62, "빌드", false)
  const row = await header(80, 6)
  expect(row).toContain("1: sh ×")
  expect(row).toContain("2: 빌드 ×  +")
  const spans = t.captureSpans().lines[view.y]!.spans
  const first = spans.find(span => span.text.includes("1: sh"))!
  const active = spans.find(span => span.text.includes("2: 빌드"))!
  expect(active.bg.equals(first.bg)).toBe(false)
  await click(row, "1: sh")
  await click(row, "×")
  await click(row, "+")
  await click(row, "−")
  const collapsed = await header()
  expect(collapsed).toContain("2: 빌드 ×  +")
  await click(collapsed, "+")
  await click(collapsed, "▴")
  const narrow = await header(40, 6)
  expect(narrow).toContain("2: 빌드  +")
  await click(narrow, "+")
  await click(narrow, "▾")
  expect(actions).toEqual(["31", "close:62", "new", "toggle", "new", "toggle", "new", "list"])
})
