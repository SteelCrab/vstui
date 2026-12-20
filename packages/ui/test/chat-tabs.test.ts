import { afterEach, expect, test } from "bun:test"
import { BoxRenderable, ImageRenderable, type NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { Conversations, type Chat, type WorkspaceAction } from "../src/agent-workspace"
import { ChatTabs } from "../src/chat-tabs"
import { applyTheme, color, currentTheme, theme } from "../src/theme"
import { usageInk } from "../src/usage-icons"

const initial = currentTheme()
let active: TestRendererSetup | null = null
afterEach(async () => {
  await active?.dispose()
  active = null
  applyTheme(initial)
})

async function setup(wide = false, images = false) {
  const t = await createTestRenderer({ width: 100, height: 4 })
  active = t
  const sessions = new Conversations()
  const actions: WorkspaceAction[] = []
  const tabs = new ChatTabs(t.renderer, action => actions.push(action), images)
  if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  if (wide) {
    const header = new BoxRenderable(t.renderer, { height: 3, flexDirection: "row" })
    header.add(new BoxRenderable(t.renderer, { width: 20, height: 3 }))
    tabs.height = 3
    tabs.flexGrow = 1
    header.add(tabs)
    t.renderer.root.add(new BoxRenderable(t.renderer, { height: 1 }))
    t.renderer.root.add(header)
  } else t.renderer.root.add(tabs)
  async function render(other?: Chat | readonly Chat[]) {
    tabs.sync(sessions.chats, sessions.active, other)
    await t.renderOnce()
    if (images) await t.renderOnce()
    return t.captureCharFrame().split("\n")[tabs.y + Math.floor(tabs.height / 2)]!
  }
  return { t, tabs, sessions, actions, render }
}

function finish(chat: Chat, title: string) {
  chat.begin(1, title, null, 0)
  chat.apply(1, { type: "done", ok: true, stopped: false })
}

function cell(t: TestRendererSetup, x: number, y: number) {
  for (const span of t.captureSpans().lines[y]!.spans) {
    if (x < span.width) return span
    x -= span.width
  }
  throw new Error("Cell outside of the tab strip")
}

test("a shared header paints all rows and keeps selected, hovered and idle colors distinct", async () => {
  const { t, tabs, sessions, render } = await setup(true)
  applyTheme({ ...initial, workspace: {
    "header.background": "#102030", "header.foreground": "#ebeef1", "header.branch": "#708090",
    "chat.userBackground": "#bbeeff", "chat.userForeground": "#012345",
    "sidebar.hoverBackground": "#224466", "sidebar.hoverIcon": "#ffddee",
  } })
  finish(sessions.active, "History")
  sessions.start()
  finish(sessions.active, "Current")
  const line = await render()
  expect(tabs.x).toBe(20)
  expect(tabs.width).toBe(80)
  const y = tabs.y + 1
  const current = line.indexOf("Current")
  const history = line.indexOf("History")
  expect(current).toBeGreaterThan(tabs.x)
  expect(history).toBeGreaterThan(current)
  for (const row of [tabs.y, tabs.y + 2]) {
    expect(t.captureCharFrame().split("\n")[row]!.trim()).toBe("")
    for (const x of [tabs.x, current, history, line.indexOf("+"), tabs.x + tabs.width - 1]) {
      expect(cell(t, x, row).bg.equals(color("#102030"))).toBe(true)
    }
  }
  expect(cell(t, current, y).bg.equals(color("#bbeeff"))).toBe(true)
  expect(cell(t, current, y).fg.equals(color("#012345"))).toBe(true)
  expect(cell(t, history, y).fg.equals(color("#708090"))).toBe(true)
  await t.mockMouse.moveTo(history, tabs.y + 2)
  expect(await render()).toBe(line)
  expect(cell(t, current, y).bg.equals(color("#bbeeff"))).toBe(true)
  expect(cell(t, history, y).bg.equals(color("#224466"))).toBe(true)
  expect(cell(t, history, y).fg.equals(color("#ffddee"))).toBe(true)
  await t.mockMouse.moveTo(line.indexOf("×"), y)
  expect(await render()).toContain("Current")
})

test("split terminals never occupy an upper chat tab and a terminal-only split keeps its controls", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true)
  finish(sessions.active, "Earlier")
  const earlier = sessions.active
  sessions.start()
  sessions.active.terminal = {}
  sessions.active.customTitle = "Worker shell"
  tabs.terminal = "ready"
  const row = await render()
  expect(row).toContain("Earlier")
  expect(row).not.toContain("Worker shell")
  expect(row).not.toContain("×")
  sessions.close(earlier)
  const only = await render()
  expect(only).toContain(">_")
  expect(only).toContain("+")
  expect(only).not.toContain("Worker shell")
  await t.mockMouse.click(only.indexOf("+"), tabs.y)
  expect(actions).toEqual(["new"])
})

test("provider icons share the chat drag target and wheel gestures use keyboard tab navigation", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true)
  const first = sessions.active
  finish(first, "First")
  sessions.start()
  sessions.active.terminal = {}
  sessions.start("codex")
  const current = sessions.active
  finish(current, "Current")
  const line = await render()
  const from = line.indexOf("◎")
  const to = line.indexOf("✳")
  const row = tabs.y + 1
  const drops: [Chat, Chat | undefined][] = []
  tabs.dragTab = (chat, x, y, commit) => {
    if (commit) drops.push([chat, tabs.tabAt(x, y)])
  }
  await t.mockMouse.drag(from, row, to, row)
  expect(drops).toEqual([[current, first]])
  expect(actions).toHaveLength(0)
  await t.mockMouse.scroll(from, row, "down")
  await t.mockMouse.scroll(from, row, "up")
  expect(actions).toEqual(["nextChat", "previousChat"])
})

test("the entire shared header target works for selection, closing, opening, splitting and cycling", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true)
  const original = sessions.active
  finish(original, "Earlier")
  sessions.start()
  finish(sessions.active, "Current")
  const line = await render()
  const top = tabs.y
  const bottom = top + tabs.height - 1
  await t.mockMouse.click(line.indexOf("Earlier"), top)
  await t.mockMouse.click(line.indexOf("×"), bottom)
  await t.mockMouse.click(line.indexOf("+") - 1, bottom)
  await t.mockMouse.click(line.lastIndexOf("…"), top)
  await t.mockMouse.click(line.indexOf("◫") + 1, top)
  await t.mockMouse.click(line.indexOf("▾"), bottom)
  await t.mockMouse.scroll(line.indexOf("Current"), top, "up")
  await t.mockMouse.scroll(line.indexOf("Current"), bottom, "down")
  expect(actions).toEqual([original, "closeChat", "new", "addTab", "splitMenu", "tabs", "previousChat", "nextChat"])

  tabs.height = 1
  t.resize(38, 4)
  const compact = await render()
  expect(compact).toContain("Curr")
  await t.mockMouse.click(compact.indexOf("×"), bottom)
  expect(actions).toHaveLength(8)
  await t.mockMouse.click(compact.indexOf("×"), top)
  expect(actions.at(-1)).toBe("closeChat")
})

test("wide tabs use free space for the active title and short neighbors before truncating long text", async () => {
  const { t, sessions, render } = await setup(true)
  t.resize(138, 4)
  const titles = ["저장하지 않은 파일 검토", "Git 변경 목록 정리", "채팅을 첫 화면으로 바꿔 줘."]
  for (const title of titles) {
    sessions.start()
    finish(sessions.active, title)
  }
  const wide = await render()
  for (const title of titles) expect(wide).toContain(title)
  expect(wide.slice(0, wide.indexOf("+"))).not.toContain("…")
  t.resize(108, 4)
  const narrow = await render()
  expect(narrow).toContain(titles[2]!)
  expect(narrow.slice(0, narrow.indexOf("+"))).toContain("…")
  expect(narrow).toContain("×")
  expect(narrow).toContain("▾")
})

function graphics(tabs: ChatTabs) {
  return (tabs.getChildren() as Renderable[])
    .filter((view): view is ImageRenderable => view instanceof ImageRenderable && !!view.source)
    .sort((a, b) => a.x - b.x)
}

function inkWidth(image: ImageRenderable, start: number, cells: number, ink: string): number {
  const raw = (image.source as NativeImage).raw("rgba8")
  const [r, g, b] = color(ink).toInts()
  let left = raw.width
  let right = -1
  for (let y = 0; y < raw.height; y++) {
    for (let x = start * 18; x < (start + cells) * 18; x++) {
      const offset = (y * raw.width + x) * 4
      if (raw.data[offset] === r && raw.data[offset + 1] === g && raw.data[offset + 2] === b) {
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
    }
  }
  return Math.max(0, right - left + 1)
}

test("running and question states remain distinct from provider icons with and without graphics", async () => {
  const { tabs, sessions, render } = await setup(true, true)
  finish(sessions.active, "Check")
  sessions.active.question = { question: "Proceed?", options: ["Yes", "No"] }
  sessions.start("codex")
  sessions.active.begin(2, "Build", null, 0)
  await render()
  const [titles] = graphics(tabs)
  if (!titles) throw new Error("Missing chat tab graphics")
  expect(inkWidth(titles, 0, 4, theme.editorWarning)).toBeGreaterThan(8)
  const running = titles.source
  tabs.pickerBottom = tabs.y + 1
  const fallback = await render()
  expect(fallback).toContain("● ◎ Build")
  expect(fallback).toContain("? ✳ Check")
  expect(fallback).not.toContain("×")
  sessions.active.apply(2, { type: "done", ok: true, stopped: false })
  sessions.active.shells.add(1, "Shell", false)
  const finished = await render()
  expect(finished).toContain("◎ Build")
  expect(finished).not.toContain("›_")
  tabs.pickerBottom = 0
  await render()
  expect(titles.source).not.toBe(running)
  expect(inkWidth(titles, 0, 4, theme.editorWarning)).toBe(0)
})

test("a 230-column header draws the provider, close and plus together and caches the right toolbar separately", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true, true)
  t.resize(230, 58)
  applyTheme({ ...initial, workspace: {
    "header.background": "#eeedf3", "header.foreground": "#392c4c",
    "chat.userForeground": "#3d2555", "chat.userBackground": "#d6c5ee",
    "sidebar.hoverIcon": "#801fc9", "composer.background": "#e9def7",
  } })
  tabs.appearance = { ...tabs.appearance, accent: "#7435a7" }
  const first = sessions.active
  finish(first, "Previous")
  sessions.start()
  finish(sessions.active, "새 채팅")
  await render()
  const [titles, tools] = graphics(tabs)
  if (!titles || !tools) throw new Error("Missing title or toolbar image")
  expect([titles.x, titles.width, tools.x, tools.width, tools.height]).toEqual([22, 38, 211, 17, 3])
  const claude = usageInk("claude", "#3d2555", initial.type === "light")
  expect(inkWidth(titles, 0, 4, claude)).toBeGreaterThanOrEqual(28)
  expect(inkWidth(titles, 13, 4, "#3d2555")).toBeGreaterThanOrEqual(26)
  expect(inkWidth(titles, titles.width - 5, 5, "#7435a7")).toBeGreaterThanOrEqual(42)
  expect(inkWidth(tools, 0, 5, "#392c4c")).toBeGreaterThanOrEqual(34)
  expect(inkWidth(tools, 6, 5, "#392c4c")).toBeGreaterThanOrEqual(44)
  expect(inkWidth(tools, 12, 5, "#392c4c")).toBeGreaterThanOrEqual(38)
  const titleSource = titles.source
  const toolSource = tools.source
  await render()
  expect(titles.source).toBe(titleSource)
  expect(tools.source).toBe(toolSource)
  await t.mockMouse.moveTo(213, tabs.y + 1)
  await render()
  expect(titles.source).toBe(titleSource)
  expect(tools.source).not.toBe(toolSource)
  expect(inkWidth(tools, 0, 5, "#801fc9")).toBeGreaterThanOrEqual(34)

  await t.mockMouse.click(35, tabs.y)
  await t.mockMouse.click(40, tabs.y + 2)
  await t.mockMouse.click(titles.x + titles.width - 3, tabs.y + 2)
  await t.mockMouse.click(213, tabs.y)
  await t.mockMouse.click(216, tabs.y + 1) // gap
  await t.mockMouse.click(219, tabs.y + 1)
  await t.mockMouse.click(225, tabs.y + 2)
  expect(actions).toEqual(["closeChat", first, "new", "addTab", "splitMenu", "tabs"])
  tabs.terminal = "active"
  await render()
  expect([tools.x, tools.width]).toEqual([205, 23])
  expect(inkWidth(tools, 0, 5, "#3d2555")).toBeGreaterThanOrEqual(42)
  await t.mockMouse.click(35, tabs.y + 1)
  await t.mockMouse.click(207, tabs.y + 1)
  await t.mockMouse.click(213, tabs.y + 1)
  await t.mockMouse.click(219, tabs.y + 1)
  await t.mockMouse.click(225, tabs.y + 1)
  expect(actions.slice(6)).toEqual(["closeChat", "terminal", "addTab", "splitMenu", "tabs"])
})

test("picker, protocol and compact header changes restore the cell controls and hide title images", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true, true)
  await render()
  expect(graphics(tabs)).toHaveLength(2)
  finish(sessions.active, "Review the changes")
  await render()
  expect(graphics(tabs)).toHaveLength(2)
  tabs.pickerBottom = tabs.y + 1
  expect(await render()).toContain("Review the changes")
  expect(graphics(tabs)).toHaveLength(0)
  tabs.pickerBottom = 0
  await render()
  expect(graphics(tabs)).toHaveLength(2)
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const fallback = await render()
  expect(graphics(tabs)).toHaveLength(0)
  await t.mockMouse.click(fallback.indexOf("+"), tabs.y)
  setRendererCapabilities(t.renderer, { kitty_graphics: true })
  await render()
  expect(graphics(tabs)).toHaveLength(2)
  tabs.height = 1
  const compact = await render()
  expect(graphics(tabs)).toHaveLength(0)
  await t.mockMouse.click(compact.indexOf("×"), tabs.y)
  expect(actions).toEqual(["new", "closeChat"])
})

test("all other panes have a split marker and keep separate selection targets", async () => {
  const { t, tabs, sessions, render, actions } = await setup(true)
  const a = sessions.active
  finish(a, "First")
  sessions.start()
  const b = sessions.active
  finish(b, "Second")
  sessions.start()
  finish(sessions.active, "Focus")
  const line = await render([a, b])
  expect(line).toContain("◫ ✳ First")
  expect(line).toContain("◫ ✳ Second")
  expect(line).not.toContain("◫ ✳ Focus")
  expect(line).toContain("▣")
  await t.mockMouse.click(line.indexOf("First"), tabs.y)
  await t.mockMouse.click(line.indexOf("Second"), tabs.y + 2)
  expect(actions).toEqual([a, b])
  const single = await render([])
  expect(single).not.toContain("▣")
  expect(single).not.toContain("◫ ✳ First")
})

test("a single empty chat has its own tab, a neighboring new-chat button and separate right-side menus", async () => {
  const { t, tabs, sessions, render, actions } = await setup()
  const line = await render()
  expect(line).toMatch(/^\s*✳ New Chat +× +\+ +… +◫\s*$/)
  expect(line.indexOf("+") - line.indexOf("×")).toBeLessThanOrEqual(4)
  expect(line.indexOf("…")).toBeGreaterThan(tabs.width - 8)
  expect(tabs.tabAt(line.indexOf("✳"), 0)).toBe(sessions.active)
  expect(tabs.tabAt(line.indexOf("+"), 0)).toBeUndefined()
  await t.mockMouse.click(line.indexOf("+"), 0)
  await t.mockMouse.click(line.indexOf("…"), 0)
  await t.mockMouse.click(line.indexOf("◫"), 0)
  expect(actions).toEqual(["new", "addTab", "splitMenu"])
})

test("tabs select the correct chat, keep drafts private and close only the focused tab", async () => {
  const { t, sessions, actions, render } = await setup()
  const first = sessions.active
  first.input.set("unsent secret")
  sessions.start()
  const second = sessions.active
  finish(second, "Search results")
  const line = await render(first)
  expect(line).toContain("Search results")
  expect(line).toContain("New Chat")
  expect(line).not.toContain("secret")
  expect(line.match(/×/g)).toHaveLength(1)
  await t.mockMouse.click(line.indexOf("New Chat"), 0)
  await t.mockMouse.click(line.indexOf("×"), 0)
  await t.mockMouse.click(line.indexOf("▣"), 0)
  await t.mockMouse.click(line.indexOf("▾"), 0)
  expect(actions).toEqual([first, "closeChat", "splitMenu", "tabs"])
  second.begin(2, "continue", null, 0)
  expect(await render(first)).not.toContain("×")
})

test("narrow strips keep the active title and use separate cells for controls while cycling", async () => {
  const { t, sessions, actions, render } = await setup()
  for (let i = 0; i < 12; i++) {
    if (i > 0) sessions.start()
    finish(sessions.active, "Tab" + i)
  }
  t.resize(18, 4)
  sessions.cycle(-1)
  const line = await render()
  expect(line).toContain("Tab0")
  for (const glyph of ["×", "+", "…", "◫", "▾"]) await t.mockMouse.click(line.indexOf(glyph), 0)
  expect(actions).toEqual(["closeChat", "new", "addTab", "splitMenu", "tabs"])
  sessions.cycle(1)
  expect(await render()).toContain("Tab11")
  sessions.cycle(6)
  expect(await render()).toContain("Tab5")
  t.resize(8, 4)
  expect(await render()).toContain("Tab5")
})

test("force creates an empty split, closing preserves running work and the last account remains selected", () => {
  const sessions = new Conversations()
  const first = sessions.active
  sessions.start("codex", { id: "home", label: "Home" }, true)
  const second = sessions.active
  expect(sessions.chats).toHaveLength(2)
  first.begin(1, "working", null, 0)
  expect(sessions.close(first)).toBe(false)
  first.apply(1, { type: "done", ok: true, stopped: false })
  expect(sessions.close(first)).toBe(true)
  expect(sessions.active).toBe(second)
  expect(sessions.close(first)).toBe(false)
  second.input.set("discard")
  expect(sessions.close(second)).toBe(true)
  expect(sessions.chats).toHaveLength(1)
  expect(sessions.active).not.toBe(second)
  expect(sessions.active.accountId).toBe("home")
  expect(sessions.active.provider).toBe("Codex · Home")
  expect(sessions.active.input.text).toBe("")
})
