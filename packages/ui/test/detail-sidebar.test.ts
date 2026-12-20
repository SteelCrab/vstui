import { homedir } from "node:os"
import { join } from "node:path"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { Conversations, type Chat, type WorkspaceAction } from "../src/agent-workspace"
import { WorkerGroup, ChatWorker } from "../src/worker-group"
import { DetailSidebar } from "../src/detail-sidebar"
import { width } from "../src/draw"
import type { KeyInput } from "../src/keymap"
import { projectColor } from "../src/project-icons"
import { RemoteModel } from "../src/remote-view"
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

test("a tab with two agents gets its own row, with both agents side by side under it", async () => {
  const { add, render, sessions, actions, t } = await setup(34, 22, false, true)
  const first = add("Website")
  sessions.addAgent("codex")
  const second = sessions.active
  second.customTitle = "Tests"
  const rows = await render()
  const tab = rows.findIndex(row => row.includes("Tab 1"))
  const website = rows.findIndex(row => row.includes("Website"))
  const tests = rows.findIndex(row => row.includes("Tests"))
  expect(tab).toBeGreaterThan(0)
  expect(website).toBe(tab + 1)
  expect(tests).toBe(tab + 2)
  const x = rows[tests]!.indexOf("Tests")
  expect(rows[website]!.indexOf("Website")).toBe(x)
  expect(x).toBeGreaterThan(rows[tab]!.indexOf("Tab 1"))
  await t.mockMouse.click(x, tests)
  expect(actions).toEqual([second])
  await t.mockMouse.click(rows[tab]!.indexOf("Tab 1"), tab)
  expect(actions.pop()).toEqual({ openTab: second })
  expect(first.tab).toBe(second.tab)
  // A right click opens the menu of the agent, or of the whole tab.
  await t.mockMouse.click(x, website, 2)
  expect(actions.pop()).toEqual({ contextMenu: "pane", chat: first, x, y: website })
  await t.mockMouse.click(rows[tab]!.indexOf("Tab 1"), tab, 2)
  expect(actions.pop()).toMatchObject({ contextMenu: "tab", chat: second })
  first.workspaceTab.customTitle = "Release"
  expect((await render()).join("\n")).toContain("Release")
})

test("a single agent is its own tab: no tab row, and a right click opens the tab menu", async () => {
  const { add, render, actions, t } = await setup(34, 22, false, true)
  const chat = add("Website")
  const rows = await render()
  expect(rows.join("\n")).not.toContain("Tab 1")
  const y = rows.findIndex(row => row.includes("Website"))
  await t.mockMouse.click(rows[y]!.indexOf("Website"), y, 2)
  expect(actions.pop()).toMatchObject({ contextMenu: "tab", chat })
})

test("subagents fold under a single chat and can be reached by mouse or keyboard", async () => {
  const { add, panel, render, actions, sessions, t } = await setup(31, 18, false, true)
  const chat = add("Main conversation")
  const group = new WorkerGroup()
  const first = new ChatWorker(1, "Parse sources")
  const second = new ChatWorker(2, "Inspect sidebar")
  second.state = "completed"
  group.jobs.push(first, second)
  chat.addGroup(group)
  const rows = await render()
  const parent = rows.findIndex(row => row.includes("Main conversation"))
  expect(parent).toBeGreaterThan(0)
  expect(rows[parent + 1]).toContain("●  Parse sources")
  expect(rows[parent + 2]).toContain("✓  Inspect sidebar")
  expect(sessions.chats).toHaveLength(1)
  await t.mockMouse.click(12, parent + 2)
  expect(actions.pop()).toEqual({ chat, group, worker: second })
  await t.mockMouse.click(rows[parent]!.lastIndexOf("▾"), parent)
  expect(actions.pop()).toEqual({ chat, group, fold: true })
  group.folded = true
  expect((await render()).join("\n")).not.toContain("Parse sources")
  panel.key(key("right"))
  expect(actions.pop()).toEqual({ chat, group, fold: true })
  group.folded = false
  await render()
  panel.key(key("right"))
  panel.key(key("enter"))
  expect(actions.pop()).toEqual({ chat, group, worker: first })
})

test("one chat folds all turns and routes each worker back to its own report", async () => {
  const { add, panel, render, actions, t } = await setup(34, 18, false, true)
  const chat = add("Investigate")
  const previous = new WorkerGroup(1)
  previous.updateNative("same-id", "Earlier review", "completed")
  previous.folded = true
  chat.entries.push({ kind: "note", text: "", group: previous })
  chat.latestGroup = previous
  await render()

  const latest = new WorkerGroup(2)
  latest.updateNative("same-id", "Live review", "running")
  chat.addGroup(latest)
  chat.entries.push({ kind: "note", text: "", group: latest })
  const rows = await render()
  const parent = rows.findIndex(row => row.includes("Investigate"))
  expect(rows.filter(row => row.includes("Investigate"))).toHaveLength(1)
  expect(rows[parent]).toMatch(/●.*✳.*Investigate.*▾/)
  expect(rows[parent + 1]).toContain("●  Live review")
  expect(rows[parent + 2]).toContain("✓  Earlier review")
  expect(rows.filter(row => row.includes("review"))).toHaveLength(2)
  expect(rows.join("")).not.toContain("same-id")

  const older = previous.jobs[0]!
  await t.mockMouse.click(14, parent + 2)
  expect(actions.pop()).toEqual({ chat, group: previous, worker: older })
  chat.showWorkers(previous, older)
  await render()
  panel.key(key("return"))
  expect(actions.pop()).toEqual({ chat, group: previous, worker: older })
  panel.key(key("left"))
  panel.key(key("enter"))
  expect(actions.pop()).toBe(chat)

  latest.updateNative("same-id", "Live review", "completed")
  latest.updateNative("other", "New worker", "failed")
  const updated = await render()
  expect(updated[parent + 1]).toContain("✓  Live review")
  expect(updated[parent + 2]).toContain("!  New worker")
  expect(updated[parent + 3]).toContain("✓  Earlier review")
  await t.mockMouse.click(updated[parent]!.lastIndexOf("▾"), parent)
  expect(actions.pop()).toEqual({ chat, group: latest, fold: true })
  latest.folded = true
  expect((await render()).join("")).not.toMatch(/review|New worker/)
  latest.folded = false
  expect((await render()).filter(row => row.includes("review"))).toHaveLength(2)
  chat.clear()
  expect((await render()).join("")).not.toMatch(/review|New worker|Investigate/)
})

test("the active project shares one surface and a muted location across its nested rows", async () => {
  const { t, render, add, actions } = await setup(34, 30, false, true)
  add("Earlier")
  const chat = add("Selected")
  chat.shells.add(1, "Regular shell", false)
  const group = new WorkerGroup(2)
  group.updateNative("a", "Inspect", "running")
  chat.addGroup(group)
  const root = join(homedir(), "work", "demo")
  const rows = await render(undefined, root)
  const project = rows.findIndex(row => row.includes("demo"))
  const parent = project + 2
  const child = parent + 2
  expect(rows[project + 1]).toContain("~/work/demo")
  expect(rows[parent]!.indexOf("Selected")).toBeGreaterThan(rows[project]!.indexOf("demo"))
  expect(rows[child]!.indexOf("Inspect")).toBeGreaterThan(rows[parent]!.indexOf("Selected"))
  expect(rows[child + 2]).toMatch(/✓.*Earlier/)
  expect(rows.join("")).not.toMatch(/Regular shell|>_/)
  const palette = currentTheme().workspace
  const base = color(palette["sidebar.background"] ?? theme.panel).toInts()
  const groupBg = cell(t, 5, project).bg.toInts()
  expect(groupBg).not.toEqual(base)
  expect(cell(t, 5, child).bg.toInts()).toEqual(groupBg)
  expect(cell(t, 5, child + 3).bg.toInts()).toEqual(groupBg)
  expect(cell(t, 5, child + 4).bg.toInts()).toEqual(base)
  expect(cell(t, 5, parent).bg.toInts()).toEqual(color(palette["chat.userBackground"] ?? theme.treeSelected).toInts())
  const path = rows[project + 1]!.indexOf("~")
  expect(cell(t, path, project + 1).fg.toInts()).toEqual(color(palette["header.branch"] ?? theme.dim).toInts())
  await t.mockMouse.click(path, project + 1)
  await t.mockMouse.click(12, parent + 1)
  await t.mockMouse.click(12, child + 1)
  expect(actions).toEqual(["projects", chat, { chat, group, worker: group.jobs[0] }])
  const long = await render(undefined, join(homedir(), "development", "long-directory", "work", "demo"))
  expect(long[project + 1]).toContain("…/work/demo")
})

test("Kitty chat titles, trailing fold arrows, and worker rows each have a two-line target", async () => {
  const { t, render, add, actions, panel } = await setup(31, 28, true, true)
  const chat = add("Selected")
  const group = new WorkerGroup(2)
  group.updateNative("a", "Inspect", "running")
  chat.addGroup(group)
  await render()
  await t.mockMouse.click(12, 6)
  await t.mockMouse.click(28, 6)
  await t.mockMouse.click(12, 8)
  expect(actions).toEqual([chat, { chat, group, fold: true }, { chat, group, worker: group.jobs[0] }])
  panel.pickerBottom = 28
  const rows = await render()
  expect(rows[4]).toContain("/work/project")
  expect(rows[5]).toMatch(/●.*✳.*Selected.*▾/)
  expect(rows[7]).toContain("●  Inspect")
  expect(panel.getChildren().some(view => view instanceof ImageRenderable && view.source)).toBe(false)
})

test("a question marks its chat and the folded project until answered", async () => {
  const { add, panel, render } = await setup(31, 18, false, true)
  const waiting = add("Decide")
  add("Other")
  waiting.question = { question: "Which?", options: ["1. Blue", "2. Red"] }
  const initial = (await render()).filter(line => line.includes("Choosing"))
  expect(initial).toHaveLength(2)
  expect(initial[0]).toContain("Current")
  expect(initial[1]).toContain("Decide")
  panel.toggleProject("/work/project")
  const folded = (await render()).filter(line => line.includes("Choosing"))
  expect(folded).toHaveLength(1)
  expect(folded[0]).toContain("Current")
  waiting.question = undefined
  expect((await render()).join("")).not.toContain("Choosing")
})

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
  expect(actions).toEqual(["addProject", first, { projectPath: "/work/other", toggle: true }])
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

test("the project plus adds a folder and compose creates a chat under its own project", async () => {
  const { t, render, actions, panel } = await setup(31, 20, false, true)
  const lines = await render()
  for (const name of ["Current", "Orchard"]) {
    const y = lines.findIndex(line => line.includes(name))
    expect(lines[y]).not.toContain("+")
    const x = lines[y]!.lastIndexOf("✎")
    expect(x).toBeGreaterThan(0)
    await t.mockMouse.click(x, y)
  }
  expect(actions).toEqual(["new", { projectPath: "/work/other", newChat: true }])
  panel.key(key("end"))
  panel.key(key("+"))
  expect(actions.pop()).toBe("addProject")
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

test("tree child logos are centered at about 70% of the project badge with the same click area", async () => {
  const { panel, sessions, render, add, t, actions } = await setup(31, 28, true, true)
  add("Claude")
  sessions.start("codex")
  add("Codex")
  sessions.start()
  sessions.active.terminal = {}
  await render()
  const bounds = (y: number) => {
    const view = panel.getChildren().find(node => node instanceof ImageRenderable && node.source && node.width === 4 && node.y === y)
    if (!(view instanceof ImageRenderable)) throw new Error("Missing tree icon at " + y)
    const { data, width, height } = (view.source as NativeImage).raw("rgba8")
    let left = width
    let right = 0
    for (let i = 0; i < width * height; i++) {
      if ([0, 1, 2].some(c => Math.abs(data[i * 4 + c]! - data[c]!) > 8)) {
        left = Math.min(left, i % width)
        right = Math.max(right, i % width)
      }
    }
    return { x: view.x, size: right - left + 1, center: (left + right + 1) / 2 }
  }
  const project = bounds(3)
  for (const [i, chat] of sessions.chats.entries()) {
    const y = 5 + 2 * i
    const mark = bounds(y)
    expect(mark.size / project.size).toBeGreaterThanOrEqual(0.59)
    expect(mark.size / project.size).toBeLessThanOrEqual(0.78)
    expect(Math.abs(mark.center - project.center)).toBeLessThanOrEqual(2)
    await t.mockMouse.click(mark.x, y + 1)
    expect(actions.at(-1)).toBe(chat)
  }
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

test("machine rows stay pinned, deduplicate SSH aliases, and distinguish idle hosts from dropped connections", async () => {
  const { t, panel, actions, add, render } = await setup(34, 28, false, true)
  for (let i = 0; i < 24; i++) add("topic-" + i)
  const remote = new RemoteModel()
  remote.current = { host: "online", path: "/home" }
  remote.setRecent([{ host: "build", path: "/a" }, { host: "build", path: "/b" }])
  remote.setHosts(["online", "build", "spare", "extra"], "config")
  panel.machines = remote.machines()
  const lines = await render()
  expect(lines[23]).toContain("Machines  5")
  expect(lines[24]).toContain("online")
  expect(lines[24]).toContain("Connected")
  expect(lines[25]).toContain("Local Machine")
  expect(lines[26]).toContain("build")
  expect(lines[27]).toContain("spare")
  expect(lines.join("")).not.toContain("Disconnected")
  panel.key(key("end"))
  await render()
  panel.key(key("return"))
  await t.mockMouse.click(4, 23)
  await t.mockMouse.click(31, 23)
  await t.mockMouse.click(4, 25)
  expect(actions).toEqual([{ machine: "spare" }, "machines", "newMachine", { machine: null }])
  remote.disconnected = true
  panel.machines = remote.machines()
  expect((await render())[24]).toContain("Disconnected")
  panel.appearance = { ...panel.appearance, showMachines: false }
  expect((await render()).join("")).not.toContain("Machines")
  panel.key(key("end"))
  await render()
  panel.key(key("return"))
  expect(actions.at(-1)).toEqual({ projectPath: "/work/old" })
})

test("machine badges keep two-line click targets in graphics mode and free space in a very short window", async () => {
  const { t, panel, actions, render } = await setup(34, 28, true, true)
  const model = new RemoteModel()
  model.setHosts(["staging"], "config")
  panel.machines = model.machines()
  await render()
  await t.mockMouse.click(5, 27)
  expect(actions).toEqual([{ machine: "staging" }])
  panel.height = 8
  await render()
  expect(panel.getChildren().filter(image => image instanceof ImageRenderable && !!image.source).every(image => image.y < 8)).toBe(true)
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
  expect(initial).toHaveLength(23)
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
  expect(marks()).toHaveLength(21)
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
