import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { PickerModel, PickerView, type PickerItem } from "../src/picker"
import { font } from "../src/workspace-graphic"

let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
})

const agents: PickerItem[] = [
  { id: "0", label: "Claude Code", agentIcon: "claude", detail: "Active", labelMatches: [] },
  { id: "1", label: "Codex", agentIcon: "codex", detail: "New Chat", labelMatches: [] },
  { id: "2", label: "Custom", agentIcon: "custom", detail: "New Chat", labelMatches: [] },
  { id: "3", label: "공급자 계정", agentIcon: "accounts", labelMatches: [] },
]

async function setup(graphics: boolean, height = 24, items = agents) {
  const t = await createTestRenderer({ width: 64, height })
  screen = t
  if (graphics) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  const model = new PickerModel()
  model.showList(items[0]?.fontPreview ? "Font" : "에이전트", items)
  const picked: string[] = []
  const view = new PickerView(t.renderer, model, { accept: i => picked.push(model.items[i]!.id) }, true)
  t.renderer.root.add(view)
  view.visible = true
  view.left = 4
  view.width = 52
  async function render() {
    view.layoutFor(true, height)
    view.height = view.rows()
    view.requestRender()
    await t.renderOnce()
    await t.renderOnce()
    const image = view.getChildren().find(child => child instanceof ImageRenderable)
    return image?.source as NativeImage | undefined
  }
  return { t, view, model, picked, render }
}

test("project marks form a keyboard and mouse grid while narrower windows keep a list", async () => {
  const items = Array.from({ length: 34 }, (_, i) => ({
    id: String(i), label: String(i), labelMatches: [],
    projectMark: { icon: "●", color: "#315CAB" }, projectColumns: i >= 2 ? 8 : undefined,
  }))
  const { t, model, picked, view, render } = await setup(true, 28, items)
  expect(await render()).toBeDefined()
  expect(model.gridColumns).toBe(8)
  const arrow = (name: string) => model.key({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false })
  arrow("down")
  arrow("down")
  arrow("right")
  arrow("down")
  expect(model.current()?.id).toBe("11")
  arrow("up")
  expect(model.current()?.id).toBe("3")
  await t.mockMouse.click(view.x + 48, view.y + 19)
  expect(picked).toEqual(["33"])
  view.width = 40
  await t.renderOnce()
  await render()
  expect(model.gridColumns).toBe(0)
  arrow("down")
  expect(model.current()?.id).toBe("4")
})

test("agent rows in a text terminal align the status at the right edge and preserve narrow labels", async () => {
  const { t, view, render } = await setup(false)
  expect(await render()).toBeUndefined()
  const rows = t.captureCharFrame().split("\n")
  expect(rows[view.y + 4]).toMatch(/✳  Claude Code +Active +$/)
  expect(rows[view.y + 7]).toMatch(/◎  Codex +New Chat +$/)
  expect(rows[view.y + 4]?.trimEnd().length).toBe(rows[view.y + 7]?.trimEnd().length)
  expect(rows[view.y + 10]).toContain("⚇  Custom")
  expect(rows[view.y + 13]).toContain("👥  공급자 계정")
  view.width = 15
  await render()
  const compact = t.captureCharFrame()
  expect(compact).toContain("Claude Code")
  expect(compact).not.toContain("Active")
})

test("the agent card caches all four icons and follows keyboard selection, hover and click targets", async () => {
  const { t, view, model, picked, render } = await setup(true)
  const first = await render()
  if (!first) throw new Error("Missing agent picker image")
  expect(await render()).toBe(first)
  const raw = first.raw("rgba8")
  expect(raw.width).toBe(view.width * 18)
  expect(raw.height).toBe(view.height * 36)
  const shapes = new Set<string>()
  for (let i = 0; i < agents.length; i++) {
    const center = (3 + i * 3 + 1.5) * 36
    const ink: number[] = []
    for (let y = center - 32; y < center + 32; y++) {
      const base = (y * raw.width + 32) * 4
      for (let x = 40; x < 104; x++) {
        const at = (y * raw.width + x) * 4
        if (raw.data[at] !== raw.data[base]) ink.push((y - center) * 64 + x)
      }
    }
    expect(ink.length).toBeGreaterThan(250)
    shapes.add(ink.join(","))
  }
  expect(shapes.size).toBe(4)
  model.selected = 1
  const second = await render()
  expect(second).not.toBe(first)
  await t.mockMouse.moveTo(view.x + 4, view.y + 9)
  expect(await render()).not.toBe(second)
  await t.mockMouse.click(view.x + 4, view.y + 1)
  await t.mockMouse.click(view.x, view.y + 3)
  await t.mockMouse.click(view.x + 4, view.y + 3)
  await t.mockMouse.click(view.x + 47, view.y + 8)
  await t.mockMouse.click(view.x + 4, view.y + 10)
  await t.mockMouse.click(view.x + 48, view.y + 14)
  await t.mockMouse.click(view.x + 4, view.y + 15)
  expect(picked).toEqual(["0", "1", "2", "3"])
})

test("search keeps agent identity and click targets, and switches to normal menu typography for unrelated lists", async () => {
  const { t, view, model, picked, render } = await setup(true, 16)
  expect(await render()).toBeDefined()
  const filter = (query: string) => {
    model.input.set(query)
    model.setItems(model.filterList())
    return render()
  }
  expect((await filter("codex"))?.raw("rgba8").height).toBe(view.height * 36)
  expect(t.captureCharFrame()).not.toContain("codex")
  expect(model.current()?.agentIcon).toBe("codex")
  await t.mockMouse.click(view.x + 5, view.y + 4)
  expect(picked).toEqual(["1"])
  expect((await filter("missing"))?.raw("rgba8").height).toBe(view.height * 36)
  expect(model.agentMenu).toBe(true)
  expect(model.items).toHaveLength(0)
  await t.mockMouse.click(view.x + 5, view.y + 4)
  expect(picked).toEqual(["1"])
  expect(await filter("")).toBeDefined()
  model.showList("Other", [{ id: "0", label: "Codex", detail: "New Chat", labelMatches: [] }])
  expect(await render()).toBeDefined()
  expect(model.agentMenu).toBe(false)
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  expect(await render()).toBeUndefined()
  expect(t.captureCharFrame()).toContain("Codex New Chat")
})

test("Korean command search keeps the rounded header, search icon and visible insertion point on the same card", async () => {
  const { t, view, model, render } = await setup(true)
  model.show(">")
  model.setItems([{ id: "theme", label: "색 테마", labelMatches: [2, 3] }])
  async function card() {
    const raw = (await render())?.raw("rgba8")
    if (!raw) throw new Error("Missing command palette image")
    expect(raw.height).toBe(view.height * 36)
    const pixels = Buffer.from(raw.data)
    const stride = raw.width * 4
    const header = pixels.subarray(0, 3 * 36 * stride)
    const left = Buffer.concat(Array.from({ length: 3 * 36 }, (_, y) =>
      header.subarray(y * stride, y * stride + 120 * 4)))
    const rows = pixels.subarray(header.length)
    return { header, left, rows, cursor: t.renderer.getCursorState() }
  }
  const placeholder = await card()
  model.input.set(">테마")
  const typed = await card()
  expect(typed.left.equals(placeholder.left)).toBe(true)
  expect(typed.rows.equals(placeholder.rows)).toBe(true)
  expect(typed.header.equals(placeholder.header)).toBe(false)
  expect(typed.cursor).toMatchObject({ y: view.y + 2, visible: false })
  expect(t.captureCharFrame()).not.toContain("테마")
  model.input.cursor--
  const middle = await card()
  expect(middle.header.equals(typed.header)).toBe(false)
  expect(middle.cursor.x).toBeLessThan(typed.cursor.x)
  model.input.selectFrom(1)
  const selected = await card()
  expect(selected.header.equals(typed.header)).toBe(false)
  expect(selected.rows.equals(typed.rows)).toBe(true)
  expect(selected.cursor.x).toBe(typed.cursor.x)
  model.input.set(">" + "가나다라".repeat(100) + "end")
  const long = await card()
  expect(long.left.equals(typed.left)).toBe(true)
  expect(long.cursor.x).toBeGreaterThan(typed.cursor.x)
  expect(long.cursor.x).toBeLessThan(view.x + view.width - 1)
  model.setItems([])
  const empty = await card()
  expect(empty.cursor.x).toBe(long.cursor.x)
})

const fonts: PickerItem[] = [
  { id: "0", label: "Use Theme Font", fontPreview: {}, labelMatches: [] },
  ...Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 1), label: "Font " + (i + 1), fontPreview: { family: "Font " + (i + 1) }, labelMatches: [],
  })),
]

test("the font picker scrolls visible samples and accepts the original row after filtering", async () => {
  const { t, view, model, picked, render } = await setup(true, 16, fonts)
  const first = await render()
  expect(first).toBeDefined()
  expect(view.height).toBe(14)
  await t.mockMouse.scroll(view.x + 6, view.y + 5, "down")
  expect(await render()).not.toBe(first)
  await t.mockMouse.click(view.x + 41, view.y + 3)
  model.selected = 12
  await render()
  await t.mockMouse.click(view.x + 5, view.y + 12)
  model.input.set("Font 10")
  model.setItems(model.filterList())
  expect(await render()).toBeDefined()
  expect(model.current()?.label).toBe("Font 10")
  await t.mockMouse.click(view.x + 41, view.y + 4)
  expect(picked).toEqual(["1", "12", "10"])
  model.input.set("Unknown")
  model.setItems(model.filterList())
  expect((await render())?.raw("rgba8").height).toBe(view.height * 36)
  expect(model.fontMenu).toBe(true)
  expect(model.items).toHaveLength(0)
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  expect(await render()).toBeUndefined()
  expect(t.captureCharFrame()).toContain("Unknown")
  expect(t.captureCharFrame()).toContain("No results")
  expect(t.renderer.getCursorState().visible).toBe(true)
})

test("size specimens scale within the same image without changing the current workspace font", async () => {
  const current = font(18)
  const { render } = await setup(true, 24, [85, 120].map(scale => ({
    id: String(scale), label: scale + "%", labelMatches: [], fontPreview: { scale },
  })))
  const card = await render()
  if (!card) throw new Error("Missing size preview")
  expect(await render()).toBe(card)
  expect(font(18)).toBe(current)
  const raw = card.raw("rgba8")
  // Compare the occupied width of the same sample to avoid relying on any installed font.
  function sampleWidth(row: number): number {
    const center = (4 + 2 * row) * 36
    let left = raw.width
    let right = 0
    for (let y = center - 25; y < center + 25; y++) {
      const base = (y * raw.width + raw.width - 40) * 4
      for (let x = raw.width - 350; x < raw.width - 44; x++) {
        if (raw.data[(y * raw.width + x) * 4] === raw.data[base]) continue
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
    }
    return right - left
  }
  expect(sampleWidth(0)).toBeGreaterThan(20)
  expect(sampleWidth(1)).toBeGreaterThan(sampleWidth(0))
})

test("font menus on text-only terminals keep compact labels and accept mouse selections", async () => {
  const { t, view, picked, render } = await setup(false, 24, fonts)
  expect(await render()).toBeUndefined()
  const rows = t.captureCharFrame().split("\n")
  expect(rows[view.y + 3]).toContain("Use Theme Font")
  expect(rows[view.y + 4]).toContain("Font 1")
  await t.mockMouse.click(view.x + 4, view.y + 4)
  expect(picked).toEqual(["1"])
})
