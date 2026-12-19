import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { Conversations, type Chat, type WorkspaceAction } from "../src/agent-workspace"
import { DetailSidebar } from "../src/detail-sidebar"
import { width } from "../src/draw"
import type { KeyInput } from "../src/keymap"
import { applyTheme, color, currentTheme, theme } from "../src/theme"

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

async function setup(cols = 31, rows = 18) {
  const t = await createTestRenderer({ width: cols + 4, height: rows })
  screen = t
  const sessions = new Conversations()
  const actions: WorkspaceAction[] = []
  const panel = new DetailSidebar(t.renderer, action => actions.push(action))
  panel.visible = true
  panel.width = cols
  panel.height = rows
  t.renderer.root.add(panel)
  async function render(other?: Chat, currentRoot = "/work/project") {
    panel.sync(projects, currentRoot, sessions.chats, sessions.active, other)
    await t.renderOnce()
    return t.captureCharFrame().split("\n").map(s => s.trimEnd())
  }
  function add(title: string) {
    if (sessions.active.entries.length) sessions.start()
    const chat = sessions.active
    chat.begin(1, title, null, 0)
    chat.apply(1, { type: "done", ok: true, stopped: false })
    return chat
  }
  return { t, sessions, actions, panel, render, add }
}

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
  expect(cell(t, 2, project).fg.toInts()).toEqual(color(palette["sidebar.activeIcon"]).toInts())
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
