import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { Conversations, type Chat, type WorkspaceAction } from "../src/agent-workspace"
import { DetailSidebar } from "../src/detail-sidebar"
import { width } from "../src/draw"
import type { KeyInput } from "../src/keymap"
import { projectColor } from "../src/project-icons"
import { applyTheme, color, currentTheme, theme } from "../src/theme"
import { usageInk } from "../src/usage-icons"

const original = currentTheme()
let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
  applyTheme(original)
})

function cell(t: TestRendererSetup, x: number, y: number) {
  for (const span of t.captureSpans().lines[y]!.spans) {
    if (x < span.width) return span
    x -= span.width
  }
  throw new Error("No rendered cell")
}

const projects = [
  { name: "Orchard", path: "/work/other", icon: "A", chatCount: 12 },
  { name: "Current", path: "/work/project", icon: "★" },
  { name: "Archives", path: "/work/archive", icon: "" },
  { name: "Notes", path: "/work/notes", icon: "✦" },
  { name: "Older Project", path: "/work/old", icon: "" },
]

const key = (name: string): KeyInput => ({ name, sequence: "", ctrl: false, meta: false, shift: false, option: false })

async function setup(cols = 31, rows = 18, images = false, grouped = false) {
  const t = await createTestRenderer({ width: cols + 4, height: rows })
  screen = t
  const sessions = new Conversations()
  const actions: WorkspaceAction[] = []
  if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  const reads: string[] = []
  const panel = new DetailSidebar(t.renderer, action => actions.push(action), images, path => {
    reads.push(path)
    return [{ layoutId: "123", providerId: "codex", title: "Saved discussion" }]
  })
  if (!grouped) panel.appearance = { ...panel.appearance, groupChatsByProject: false }
  panel.visible = true
  panel.width = cols
  panel.height = rows
  t.renderer.root.add(panel)
  async function render(other?: Chat, currentRoot = "/work/project") {
    panel.sync(projects, currentRoot, sessions.chats, sessions.active, other)
    await t.renderOnce()
    if (images) await t.renderOnce()
    return t.captureCharFrame().split("\n").map(s => s.trimEnd())
  }
  function add(title: string) {
    if (sessions.active.entries.length) sessions.start()
    const chat = sessions.active
    chat.begin(1, title, null, 0)
    chat.apply(1, { type: "done", ok: true, stopped: false })
    return chat
  }
  return { t, sessions, actions, panel, render, add, reads }
}

test("default tree groups chats under their projects and reads history only on expansion", async () => {
  const { t, render, actions, add, panel, reads, sessions } = await setup(31, 18, false, true)
  const first = add("Active topic")
  sessions.start()
  sessions.active.input.set("Unsent text")
  const initial = await render()
  const header = initial.findIndex(s => s.includes("Projects"))
  expect(initial.join("")).not.toMatch(/Chats|Unsent text|Saved discussion/)
  expect(initial[header + 1]).toContain("Current")
  expect(initial[header + 2]).toContain("New Chat")
  expect(initial[header + 3]).toContain("Active topic")
  expect(initial[header + 4]).toContain("Orchard")
  expect(initial[header + 3]!.indexOf("Active topic")).toBeGreaterThan(initial[header + 1]!.indexOf("Current"))
  expect(initial.join("")).toContain("Older Project")
  expect(reads).toEqual([])
  await t.mockMouse.click(initial[header]!.indexOf("+"), header)
  await t.mockMouse.click(10, header + 3)
  await t.mockMouse.click(initial[header + 4]!.indexOf("▸"), header + 4)
  expect(actions).toEqual(["new", first, { projectPath: "/work/other", toggle: true }])
  panel.toggleProject("/work/other")
  const expanded = await render()
  expect(expanded[header + 5]).toContain("Saved discussion")
  await t.mockMouse.click(10, header + 5)
  expect(actions.at(-1)).toEqual({ projectPath: "/work/other", chatId: "123" })
  panel.toggleProject("/work/project")
  const collapsed = (await render()).join("")
  expect(collapsed).not.toContain("Active topic")
  expect(collapsed).toContain("Saved discussion")
  expect(reads).toEqual(["/work/other"])
  panel.appearance = { ...panel.appearance, groupChatsByProject: false }
  const separate = (await render()).join("")
  expect(separate).toContain("Chats")
  expect(separate).toContain("Active topic")
  expect(separate).not.toContain("Saved discussion")
})

test("Kitty tree arrows and indented provider logos have separate two-line hit areas", async () => {
  const { panel, t, actions, render, add } = await setup(31, 28, true, true)
  const chat = add("Current topic")
  await render()
  const mark = (y: number) => panel.getChildren().find(view => view instanceof ImageRenderable && !!view.source && view.width === 4 && view.y === y)
  const project = mark(3)
  const active = mark(5)
  if (!project || !active) throw new Error("Missing project or chat icon")
  expect(active.x).toBeGreaterThan(project.x)
  await t.mockMouse.click(active.x + 1, 6)
  await t.mockMouse.click(2, 8)
  expect(actions).toEqual([chat, { projectPath: "/work/other", toggle: true }])
  panel.toggleProject("/work/other")
  await render()
  expect(mark(9)?.x).toBe(active.x)
  await t.mockMouse.click(active.x, 10)
  expect(actions.at(-1)).toEqual({ projectPath: "/work/other", chatId: "123" })
})

test("the grouped tree scrolls through all projects and supports keyboard traversal", async () => {
  const { panel, actions, render } = await setup(31, 5, false, true)
  await render()
  panel.key(key("end"))
  expect((await render()).join("")).toContain("Older Project")
  panel.key(key("right"))
  expect(actions.pop()).toEqual({ projectPath: "/work/old", toggle: true })
  panel.toggleProject("/work/old")
  panel.key(key("right"))
  expect((await render()).join("")).toContain("Saved discussion")
  panel.key(key("enter"))
  expect(actions.pop()).toEqual({ projectPath: "/work/old", chatId: "123" })
  panel.key(key("end"))
  panel.key(key("left"))
  panel.key(key("left"))
  expect(actions.pop()).toEqual({ projectPath: "/work/old", toggle: true })
  panel.key(key("home"))
  expect((await render()).join("")).toContain("Current")
})

test("current project stays above recent projects, with exact project and section targets", async () => {
  const { t, render, actions } = await setup()
  const lines = await render()
  const header = lines.findIndex(s => s.includes("Projects"))
  const chats = lines.findIndex(s => s.includes("Chats"))
  expect(lines[header + 1]).toContain("★")
  expect(lines[header + 1]).toContain("Current")
  expect(lines[header + 1]).toEndWith("1")
  expect(lines[header + 2]).toContain("Orchard")
  expect(lines[header + 2]).toEndWith("12")
  expect(lines.join("\n")).not.toContain("Older Project")
  await t.mockMouse.click(lines[header]!.indexOf("…"), header)
  await t.mockMouse.click(8, header + 1)
  await t.mockMouse.click(8, header + 2)
  await t.mockMouse.click(6, chats)
  await t.mockMouse.click(lines[chats]!.indexOf("+"), chats)
  await t.mockMouse.click(lines[header]!.indexOf("×"), header)
  expect(actions).toEqual(["projects", "projects", { projectPath: "/work/other" }, "chats", "new", "details"])
})

test("chat titles never expose unsent drafts, and split, selected and running markers remain independent", async () => {
  const { t, sessions, render, add, actions } = await setup()
  const first = add("Finish tests")
  first.begin(2, "Still running", null, 1)
  sessions.start()
  const active = sessions.active
  active.input.set("private unsent draft")
  const lines = await render(first)
  const running = lines.findIndex(s => s.includes("Finish tests"))
  const blank = lines.findIndex(s => s.includes("New Chat"))
  expect(lines.join("\n")).not.toContain("private")
  expect(lines[running]).toContain("◫")
  expect(lines[running]).toContain("●")
  const selected = currentTheme().workspace["chat.userBackground"] ?? theme.treeSelected
  expect(cell(t, 5, blank).bg.toInts()).toEqual(color(selected).toInts())
  expect(lines[blank]).not.toContain("●")
  await t.mockMouse.click(10, running)
  await t.mockMouse.click(5, blank)
  expect(actions).toEqual([first, active])
})

test("chat marks follow the provider ID, preserve titles and select the right conversation", async () => {
  const { t, sessions, add, render, actions } = await setup()
  const claude = add("Plan updates")
  sessions.start("codex", { id: "a", label: "Claude" })
  const codex = add("Run tests")
  sessions.start("custom")
  const custom = add("My agent")
  sessions.start("claude")
  const shell = sessions.active
  shell.terminal = {}
  const lines = await render()
  for (const [chat, mark] of [[claude, "✳"], [codex, "◎"], [custom, "⚇"], [shell, ">_"]] as const) {
    const y = lines.findIndex(s => s.includes(chat.title()))
    expect(lines[y]).toContain(mark)
    expect(lines[y]!.indexOf(chat.title())).toBe(5)
    await t.mockMouse.click(lines[y]!.indexOf(mark), y)
  }
  expect(actions).toEqual([claude, codex, custom, shell])
  const y = lines.findIndex(s => s.includes(claude.title()))
  expect(cell(t, 2, y).fg.toInts()).toEqual(color(usageInk("claude", theme.fg, currentTheme().type === "light")).toInts())
})

test("Kitty shows four distinct, clickable marks and clears hidden or removed chat images", async () => {
  const { t, panel, sessions, add, render, actions } = await setup(31, 28, true)
  const claude = add("Plan updates")
  sessions.start("codex")
  const codex = add("Run tests")
  sessions.start("custom")
  const custom = add("My agent")
  sessions.start()
  const shell = sessions.active
  shell.terminal = {}
  const marks = () => panel.getChildren().filter((view): view is ImageRenderable => view instanceof ImageRenderable && !!view.source)
  await render()
  const initial = marks().map(m => m.source)
  expect(initial).toHaveLength(22)
  panel.popup = { left: 33, top: 1, width: 40, height: 21 }
  await render()
  expect(marks().every((m, i) => m.source === initial[i])).toBe(true)
  panel.popup = undefined
  const shapes = new Set<string>()
  for (const chat of [claude, codex, custom, shell]) {
    const y = 15 + sessions.chats.indexOf(chat) * 2
    const mark = marks().find(image => image.y === y && image.width === 4)
    if (!mark) throw new Error("Missing chat logo for " + chat.title())
    const raw = (mark.source as NativeImage).raw("rgba8")
    expect(raw.width).toBe(72)
    expect(raw.height).toBe(72)
    shapes.add(Buffer.from(raw.data).toString("base64"))
    await t.mockMouse.click(mark.x + 1, y + 1)
  }
  expect(shapes.size).toBe(4)
  expect(actions).toEqual([claude, codex, custom, shell])
  panel.pickerBottom = 28
  expect((await render()).join("\n")).toContain("◎")
  expect(marks()).toHaveLength(0)
  panel.pickerBottom = 0
  sessions.close(codex)
  panel.height = 16
  await render()
  expect(marks()).toHaveLength(20)
  expect((await render()).join("")).not.toContain("Plan updates")
  expect(marks().every(mark => mark.height === 1)).toBe(true)
  panel.width = 7
  await render()
  expect(marks()).toHaveLength(0)
})

test("selected and hovered rows use distinct backgrounds inside one-cell margins", async () => {
  const palette = {
    "sidebar.background": "#202123", "sidebar.hoverBackground": "#343638", "sidebar.activeIcon": "#9cbbff",
    "header.foreground": "#eeeedd", "header.branch": "#aba8aa", "chat.userBackground": "#192955", border: "#3a3b3f",
  }
  applyTheme({ ...original, workspace: { ...original.workspace, ...palette } })
  const { t, render, add, panel } = await setup(31, 28)
  add("Hover target")
  add("Selected chat")
  const lines = await render()
  const project = lines.findIndex(s => s.includes("Current"))
  const active = lines.findIndex(s => s.includes("Selected chat"))
  const other = lines.findIndex(s => s.includes("Hover target"))
  const header = lines.findIndex(s => s.includes("Chats"))
  const divider = lines.findIndex(s => s.includes("──"))
  expect(cell(t, 2, header).fg.toInts()).toEqual(color(palette["header.branch"]).toInts())
  expect(cell(t, 2, divider).fg.toInts()).toEqual(color(palette.border).toInts())
  expect(cell(t, 2, project).fg.toInts()).toEqual(color(projectColor("/work/project")).toInts())
  const base = color(palette["sidebar.background"]).toInts()
  const selected = color(palette["chat.userBackground"]).toInts()
  for (const row of [project, active]) {
    expect(cell(t, 0, row).bg.toInts()).toEqual(base)
    expect(cell(t, 1, row).bg.toInts()).toEqual(selected)
    expect(cell(t, 29, row).bg.toInts()).toEqual(selected)
    expect(cell(t, 30, row).bg.toInts()).toEqual(base)
  }
  expect(cell(t, 2, other).bg.toInts()).toEqual(base)
  await t.mockMouse.moveTo(6, other)
  await render()
  const hover = color(palette["sidebar.hoverBackground"]).toInts()
  expect(cell(t, 2, other).bg.toInts()).toEqual(hover)
  expect(cell(t, 0, other).bg.toInts()).toEqual(base)
  expect(cell(t, 30, other).bg.toInts()).toEqual(base)
  expect(cell(t, 2, active).bg.toInts()).toEqual(selected)
  await t.mockMouse.moveTo(6, other + 1)
  await render()
  expect(cell(t, 2, other).bg.toInts()).toEqual(base)
  panel.key(key("down"))
  await render()
  expect(cell(t, 2, other).bg.toInts()).toEqual(hover)
})

test("expanded spacing preserves scrolling, click targets and keyboard paging through a resize", async () => {
  const { t, render, add, sessions, actions, panel } = await setup(30, 24)
  for (let i = 0; i < 12; i++) add("Session " + String(i).padStart(2, "0"))
  const rows = await render()
  const project = rows.findIndex(s => s.includes("Current"))
  const first = rows.findIndex(s => s.includes("Session 11"))
  expect(rows[project + 1]).toBe("")
  expect(rows[project + 2]).toContain("Orchard")
  expect(rows[first + 1]).toBe("")
  expect(rows[first + 2]).toContain("Session 10")
  expect(rows[23]).toContain("Session 07")
  await t.mockMouse.click(6, project + 2)
  await t.mockMouse.click(6, first + 2)
  expect(actions).toEqual([{ projectPath: "/work/other" }, sessions.chats[1]!])
  await t.mockMouse.scroll(6, first, "down")
  expect((await render())[first]).toContain("Session 08")
  panel.key(key("pagedown"))
  await render()
  panel.height = 11
  const compact = await render()
  const recent = compact.findIndex(s => s.includes("Current"))
  expect(compact[recent + 1]).toContain("Orchard")
  expect(compact.some(s => s.includes("──"))).toBe(false)
  expect(compact.some(s => s.includes("Session 06"))).toBe(true)
  panel.key(key("return"))
  expect(actions.at(-1)).toBe(sessions.chats[5])
})

test("scrolling keeps project controls fixed, reaches older chats and follows a newly selected tab", async () => {
  const { t, render, add, sessions, actions } = await setup(29, 11)
  const oldest = add("Chat 00")
  for (let i = 1; i < 11; i++) add("Chat " + String(i).padStart(2, "0"))
  const top = await render()
  const header = top.findIndex(s => s.includes("Chats"))
  expect(top[header]).toContain("…")
  expect(top.join("\n")).toContain("Chat 10")
  const over = { x: 8, y: header + 1 }
  await t.mockMouse.scroll(over.x, over.y, "right")
  expect(await render()).toEqual(top)
  for (let i = 0; i < 5; i++) await t.mockMouse.scroll(over.x, over.y, "down")
  const bottom = await render()
  expect(bottom.slice(0, header + 1)).toEqual(top.slice(0, header + 1))
  expect(bottom.join("\n")).not.toContain("Chat 10")
  const last = bottom.findIndex(s => s.includes("Chat 00"))
  expect(last).toBeGreaterThan(header)
  await t.mockMouse.click(over.x, last)
  await t.mockMouse.click(top[header]!.indexOf("…"), header)
  expect(actions).toEqual([oldest, "chats"])
  sessions.active = sessions.chats[1]!
  expect((await render()).join("\n")).toContain("Chat 09")
})

test("narrow and short views align wide labels, clip safely and show a missing current project's name", async () => {
  const { panel, render, add } = await setup(17, 8)
  add("가나다라마바사아자차카타파하")
  const lines = await render(undefined, "/work/Missing")
  expect(lines.join("\n")).toContain("Missing")
  expect(lines.join("\n")).toContain("가나다")
  expect(lines.join("\n")).toContain("…")
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(17)
  panel.height = 3
  panel.width = 8
  const tiny = await render()
  expect(tiny[0]).toContain("×")
  expect(tiny[1]).toContain("+")
  for (const line of tiny) expect(width(line)).toBeLessThanOrEqual(8)
})

test("keyboard selection reaches project and chat rows without mutating the selected chat", async () => {
  const { panel, render, add, actions, sessions } = await setup(30, 10)
  const oldest = add("Oldest")
  for (let i = 0; i < 6; i++) add("Other " + i)
  const current = sessions.active
  await render()
  panel.key(key("end"))
  expect((await render()).join("\n")).toContain("Oldest")
  panel.key(key("return"))
  panel.key(key("home"))
  panel.key(key("down"))
  panel.key(key("enter"))
  panel.key(key("+"))
  panel.key(key("escape"))
  expect(actions).toEqual([oldest, { projectPath: "/work/other" }, "new", "details"])
  expect(sessions.active).toBe(current)
})
