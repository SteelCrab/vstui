import { afterEach, expect, test } from "bun:test"
import { BoxRenderable, ImageRenderable, type NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, ProjectHeader, UsageBar, WorkspaceNav, type WorkspaceAction } from "../src/agent-workspace"
import { appearance, AppearanceView } from "../src/chat-appearance"
import { iconSet } from "../src/panels"
import { applyTheme, currentTheme } from "../src/theme"
import { parseAppearance } from "../src/workspace-layout"

const before = currentTheme()
let active: TestRendererSetup | null = null
afterEach(async () => {
  await active?.dispose()
  active = null
  applyTheme(before)
})

async function setup(images = false) {
  const t = await createTestRenderer({ width: 120, height: 34 })
  active = t
  const icons = iconSet(undefined)
  const actions: WorkspaceAction[] = []
  const dispatch = (action: WorkspaceAction) => { actions.push(action) }
  const sessions = new Conversations()
  const nav = new WorkspaceNav(t.renderer, icons, dispatch)
  const header = new ProjectHeader(t.renderer, nav, dispatch)
  const usageBar = new UsageBar(t.renderer, nav, dispatch)
  const chat = new ChatWorkspace(t.renderer, sessions, icons, dispatch)
  nav.visible = header.visible = chat.visible = usageBar.visible = true
  header.project = "sample"
  usageBar.branch = "main"
  const body = new BoxRenderable(t.renderer, { flexDirection: "row", flexGrow: 1 })
  const content = new BoxRenderable(t.renderer, { flexDirection: "column", flexGrow: 1 })
  content.add(header)
  content.add(chat)
  content.add(usageBar)
  body.add(nav)
  body.add(content)
  t.renderer.root.add(body)
  if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  async function render(settings: unknown = {}) {
    nav.appearance = chat.appearance = header.appearance = usageBar.appearance = appearance(settings)
    nav.layoutFor(t.renderer.width, t.renderer.height)
    header.height = header.appearance.headerHeight
    await t.renderOnce()
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, chat, nav, header, usageBar, actions, sessions, render }
}

function images(view: Renderable): ImageRenderable[] {
  return (view.getChildren() as Renderable[]).filter((child): child is ImageRenderable => child instanceof ImageRenderable && !!child.source)
}

function pixels(view: ImageRenderable): Buffer {
  const raw = (view.source as NativeImage).raw("rgba8")
  return Buffer.from(raw.data)
}

test("theme layout parsing validates every field, discarding invalid or unknown dimensions and slots", () => {
  const invalid: string[] = []
  const parsed = parseAppearance({
    showProvider: false, showBadge: 1, iconSize: 5, composerMargin: 0, chatWidth: 39, chatPadding: -1, iconGap: 1.1,
    iconStyle: "../cat", iconStyles: { push: "duo" }, iconOrder: ["chat", "new", "chat", "git", "menu"],
    toolbar: "bottom", accent: "#34A5ff", unexpected: "field",
  }, name => invalid.push(name))
  expect(parsed).toEqual({ showProvider: false, composerMargin: 0, toolbar: "bottom", accent: "#34A5ff" })
  expect(invalid).toEqual(["showBadge", "iconSize", "chatWidth", "chatPadding", "iconGap", "iconStyle", "iconStyles", "iconOrder", "unexpected"])
  expect(parseAppearance({ sidebarWidth: 33, headerHeight: 6, userAlign: "center", accent: "##11" })).toEqual({})
})

test("the picker saves only overrides and keeps manual options and inherited per-slot styles on reset", async () => {
  const { t } = await setup()
  applyTheme({ ...before, appearance: { iconStyle: "puppy", chatWidth: 104, iconStyles: { chat: "line", git: "cat" } } })
  const user = { showBranch: false, iconStyles: { chat: "duo" } } as const
  const current = appearance(user)
  expect(current.iconStyles).toEqual({ chat: "duo", git: "cat" })
  const picker = new AppearanceView(t.renderer, () => {})
  t.renderer.root.add(picker)
  picker.open(current, user)
  const key = (name: string) => picker.key({ name, ctrl: false, shift: false, option: false, meta: false, sequence: "" })
  key("right")
  expect(picker.overrides()).toEqual({ ...user, iconSize: 3 })
  key("up")
  key("right")
  key("enter")
  expect(picker.draft).toEqual(current)
  expect(picker.overrides()).toEqual(user)
})

test("the icon picker starts on cat and can select folded ears and return to inherited defaults", async () => {
  const { t } = await setup()
  const picker = new AppearanceView(t.renderer, () => {})
  t.renderer.root.add(picker)
  picker.open(appearance())
  expect(picker.draft?.iconStyle).toBe("cat")
  const press = (name: string) => picker.key({ name, ctrl: false, shift: false, option: false, meta: false, sequence: "" })
  press("up")
  press("up")
  press("right")
  expect(picker.overrides()).toEqual({ iconStyle: "folded" })
  press("left")
  expect(picker.draft?.iconStyle).toBe("cat")
  expect(picker.overrides()).toBeNull()
})

test("the compact sidebar keeps padding clickable when the user changes icon size", async () => {
  const { nav, t, render, actions } = await setup(true)
  nav.count = 23
  for (const size of [2, 3, 4]) {
    const frame = await render(size === 2 ? {} : { iconSize: size })
    expect(nav.width).toBe(2 * size + 4)
    expect(frame).toContain("23")
    const icons = images(nav)
    expect(icons).toHaveLength(6)
    expect(icons.slice(0, 5).every(icon => icon.width === size * 2 && icon.height === size)).toBe(true)
    const gear = icons[5]!
    expect([gear.width, gear.height]).toEqual([4, 2])
    await t.mockMouse.click(gear.x + 1, gear.y + 1)
    expect(actions.splice(0)).toEqual(["settings"])
    expect(icons[1]!.y - icons[0]!.y).toBe(size + 1)
    await t.mockMouse.click(0, icons[0]!.y)
    await t.mockMouse.click(nav.width - 1, icons[3]!.y + size)
    expect(actions.splice(0)).toEqual(["new", "git"])
  }
})

test("the persistent sidebar reorders actions without moving their clicks or losing controls in narrow windows", async () => {
  const { nav, header, t, actions, render } = await setup()
  nav.count = 23
  const layout = {
    iconOrder: ["git", "new", "chat", "menu", "chats"], iconGap: 1, sidebarWidth: 16, showBranch: false,
    headerHeight: 5, showBadge: false,
  }
  const frame = await render(layout)
  expect(nav.width).toBe(16)
  expect(header.height).toBe(5)
  expect(frame).toContain("sample")
  expect(frame).not.toContain("main")
  expect(frame).not.toContain("23")
  await t.mockMouse.click(10, 2)
  await t.mockMouse.click(10, 33)
  expect(actions).toEqual(["git", "chats"])
  t.resize(42, 18)
  await render({ ...layout, sidebarWidth: 32 })
  expect(nav.width).toBe(18)
  t.resize(40, 14)
  const compact = await render({ ...layout, sidebarWidth: 5 })
  expect(compact).toContain(iconSet(undefined).glyph.scm)
  expect(nav.width).toBe(5)
})

test("custom chat and composer alignment, labels, bubble and margin apply independently", async () => {
  const { sessions, chat, render } = await setup()
  const settings = {
    chatWidth: 62, chatAlign: "left", chatPadding: 3, messagePadding: 1, userAlign: "left", userBubble: false,
    showAgentName: false, showContext: false, showProvider: false, showSendButton: false, showPlaceholder: false,
    welcomePosition: "bottom", showMascot: false, composerMargin: 3, composerPadding: 5,
  }
  chat.context = "hidden-file"
  const blank = await render(settings)
  expect(blank).not.toContain("What would you like")
  sessions.active.begin(1, "prompt", "hidden-file", 0)
  sessions.active.apply(1, { type: "text", text: "answer" })
  sessions.active.apply(1, { type: "done", ok: true, stopped: false })
  sessions.active.input.set("draft")
  const frame = await render(settings)
  expect(frame).not.toContain("Claude Code")
  expect(frame).not.toContain("hidden-file")
  expect(frame).not.toContain("▄▀██▀▄")
  const lines = frame.split("\n")
  expect(lines.find(line => line.includes("prompt"))!.indexOf("prompt")).toBe(chat.x + 4)
  expect(lines.find(line => line.includes("answer"))!.indexOf("answer")).toBe(chat.x + 4)
  expect(lines[26]!.indexOf("draft")).toBe(chat.x + 8)
})

test("welcome graphics share their chat actions with text mode and respect visibility settings", async () => {
  const { chat, actions, t, render } = await setup(true)
  const findStrip = () => images(chat).find(image => image.width > 20 && image.height === 2)
  const first = await render()
  expect(first).toContain("Ask Claude Code")
  const title = images(chat).find(image => image.width === 84 && image.height === 3)
  expect(title?.source).toBeTruthy()
  const strip = findStrip()
  if (!strip) throw new Error("missing welcome actions")
  await t.mockMouse.click(strip.x + 4, strip.y + 1)
  expect(actions).toEqual(["chats"])
  await render({ showQuickActions: false })
  expect(findStrip()).toBeUndefined()
  expect(title?.source).toBeTruthy()
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const text = await render()
  expect(title?.source).toBeFalsy()
  expect(text).toContain("What would you like to work on?")
  expect(text).toContain("Chats")
  expect(await render({ showQuickActions: false })).not.toContain("Chats")
})

test("a multiline prompt has a single rounded bubble with aligned text, hidden under overlays", async () => {
  const { chat, sessions, render } = await setup(true)
  sessions.active.begin(1, "short line\na much longer second line", null, 0)
  const lines = (await render()).split("\n")
  const first = lines.findIndex(line => line.includes("short line"))
  expect(first).toBeGreaterThan(0)
  expect(lines[first + 1]!.indexOf("a much longer")).toBe(lines[first]!.indexOf("short line"))
  const edges = () => images(chat).filter(image => image.width === 2 && image.height === 4)
  expect(edges()).toHaveLength(2)
  chat.pickerBottom = chat.y + chat.height
  await render()
  expect(edges()).toHaveLength(0)
  chat.pickerBottom = 0
  await render()
  expect(edges()).toHaveLength(2)
})

test("the footer keeps the branch separate from the project and supports precise quota and refresh actions", async () => {
  const { usageBar, t, render, actions } = await setup()
  const empty = (await render()).split("\n")
  expect(empty[1]).toContain("sample ▾")
  expect(empty[1]).not.toContain("main")
  expect(empty[1]).not.toContain("Usage")
  const y = usageBar.y
  expect(y).toBe(t.renderer.height - 1)
  const line = empty[y]!
  expect(line).toContain("main")
  expect(line).not.toContain("%")
  await t.mockMouse.click(line.indexOf("main"), y)
  await t.mockMouse.click(line.indexOf("Usage"), y)
  await t.mockMouse.click(line.indexOf("↻"), y)
  expect(actions).toEqual(["git", "accounts", "refreshUsage"])
  usageBar.usage = [
    { name: "Claude", percent: 89, window: "weekly" }, { name: "OpenAI", percent: null }, { name: "Copilot", percent: 0 },
    { name: "Custom Provider", percent: 8 },
  ]
  const usage = (await render()).split("\n")[y]!
  expect(usage).toContain("89%")
  expect(usage).toContain("◎ —")
  expect(usage).toContain("0%")
  expect(usage).not.toContain("Claude")
  await t.mockMouse.moveTo(usage.indexOf("89%"), y)
  const over = (await render()).split("\n")[y]!
  expect(over).toContain("Claude")
  expect(over).not.toContain("Weekly")
  expect(over.match(/89%/g)).toHaveLength(1)
  await t.mockMouse.click(usage.indexOf("89%"), y)
  await t.mockMouse.click(usage.indexOf("Custom"), y)
  expect(actions.slice(-2)).toEqual([{ usageProvider: "Claude" }, { usageProvider: "Custom Provider" }])
  t.resize(40, 17)
  const short = await render()
  expect(short).toContain("sample")
  expect(short).toContain("↻")
  expect(short).not.toContain("main")
  expect(short).not.toContain("Custom")
  expect(short).toContain("89%")
})

test("the detail panel toggle works independently of the project title and persistent sidebar", async () => {
  const { header, t, render, actions, nav } = await setup()
  const line = (await render()).split("\n")[1]!
  const x = line.indexOf("▤")
  await t.mockMouse.moveTo(x, 1)
  const over = (await render()).split("\n")[1]!
  expect(over).toContain("Show Sidebar")
  expect(over).not.toContain("/")
  await t.mockMouse.click(x, 1)
  header.detailsOpen = true
  const open = await render({ showProject: false })
  expect(open).toContain("Hide Sidebar")
  expect(open).not.toContain("sample")
  expect(nav.visible).toBe(true)
  await t.mockMouse.click(x, 1)
  expect(actions).toEqual(["details", "details"])
})

test("Kitty masks change for only the selected action and welcome mascot, with generated artwork overriding theme styles", async () => {
  const { t, chat, nav, render } = await setup(true)
  await render()
  const original = images(nav).map(pixels)
  expect(original).toHaveLength(6)
  const mascot = pixels(images(chat).find(image => image.width === 12)!)
  const mixed = { iconStyles: { chat: "puppy", git: "line", mark: "puppy" } }
  await render(mixed)
  expect(images(nav).map((image, i) => pixels(image).equals(original[i]!))).toEqual([true, true, false, false, true, true])
  expect(pixels(images(chat).find(image => image.width === 12)!).equals(mascot)).toBe(false)
  await render({ iconStyle: "folded" })
  expect(images(nav).map((image, i) => pixels(image).equals(original[i]!))).toEqual([false, false, false, false, false, true])
  expect(pixels(images(chat).find(image => image.width === 12)!).equals(mascot)).toBe(false)
  const left = Array<string>(16).fill("########........")
  applyTheme({ ...before, icons: { new: left, mark: left } })
  await render(mixed)
  expect(pixels(images(nav)[0]!).equals(original[0]!)).toBe(false)
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const fallback = await render(mixed)
  expect(fallback.split("\n")[1]!.slice(2, 6)).toBe("██  ")
  expect(fallback).toContain("██████      ")
  applyTheme(before)
  const cat = await render()
  const puppy = await render({ iconStyle: "puppy" })
  expect(cat).toContain("◢╷ ◣")
  expect(puppy).toContain("▛╷ ▜")
  expect(puppy).not.toEqual(cat)
  const folded = await render({ iconStyle: "folded" })
  expect(folded).toContain("▛╷ ◣")
  expect(folded).toContain("▄▄     ▄█")
})

test("account changes retain drafts and carry their labels across preference changes", () => {
  const sessions = new Conversations()
  const first = sessions.active
  first.input.set("draft for Claude")
  sessions.start("codex", { id: "office", label: "Work" })
  const work = sessions.active
  expect(first.input.text).toBe("draft for Claude")
  expect(first.providerId).toBe("claude")
  expect(work.input.text).toBe("")
  expect(work.accountId).toBe("office")
  expect(work.accountLabel).toBe("Work")
  sessions.configure("custom", ["/bin/custom"])
  expect(work.provider).toBe("Codex · Work")
  work.input.set("draft for work")
  sessions.start("codex", { id: "self", label: "Personal" })
  expect(sessions.active.provider).toBe("Codex · Personal")
  expect(work.input.text).toBe("draft for work")
  sessions.start()
  expect(sessions.active.accountId).toBeUndefined()
  expect(sessions.active.accountLabel).toBeUndefined()
  expect(sessions.active.provider).toBe("Codex")
  expect(sessions.chats).toHaveLength(3)
})

test("the local project name and icon open Projects, while a remote header keeps Files without quota actions", async () => {
  const { header, usageBar, actions, render, t } = await setup()
  header.projectIcon = "🐈"
  usageBar.usage = [{ name: "Claude", percent: 10 }]
  const local = (await render()).split("\n")
  const line = local[1]!
  const bottom = local[usageBar.y]!
  expect(line).toContain("🐈 sample ▾")
  const start = line.indexOf("🐈")
  await t.mockMouse.moveTo(start, 1)
  expect(await render()).toContain("Projects")
  await t.mockMouse.click(start, 1)
  await t.mockMouse.click(start + 5, 1)
  await t.mockMouse.click(bottom.indexOf("10%"), usageBar.y)
  expect(actions).toEqual(["projects", "projects", { usageProvider: "Claude" }])
  usageBar.usageEnabled = header.projectsEnabled = false
  header.projectIcon = ""
  const remote = await render()
  expect(remote).toContain("main")
  expect(remote).not.toContain("10%")
  expect(remote).not.toContain("↻")
  await t.mockMouse.click(start, 1)
  await t.mockMouse.click(bottom.indexOf("↻"), usageBar.y)
  expect(actions).toEqual(["projects", "projects", { usageProvider: "Claude" }, "files"])
})

test("provider symbols stay distinct in both image and text modes and vanish when overlapped, resized or disabled", async () => {
  const { usageBar, t, actions, render } = await setup(true)
  usageBar.usage = [
    { name: "Claude", percent: 89 }, { name: "Antigravity", percent: 30 },
    { name: "OpenAI", percent: 7 }, { name: "GitHub Copilot", percent: 1 },
  ]
  const frame = await render()
  const row = frame.split("\n")[usageBar.y]!
  expect(row).toContain("89%")
  const icons = images(usageBar)
  expect(icons).toHaveLength(4)
  expect(icons.every(i => i.width === 2 && i.height === 1)).toBe(true)
  const rendered = icons.map(pixels)
  expect(new Set(rendered.map(rgba => rgba.toString("base64"))).size).toBe(4)
  const fourth = icons[3]!
  await t.mockMouse.moveTo(fourth.x, fourth.y)
  expect(await render()).toContain("GitHub Copilot")
  await t.mockMouse.click(fourth.x, fourth.y)
  expect(actions).toEqual([{ usageProvider: "GitHub Copilot" }])
  usageBar.pickerBottom = usageBar.y + 1
  await render()
  expect(images(usageBar)).toHaveLength(0)
  usageBar.pickerBottom = 0
  t.resize(42, 18)
  const narrow = await render({ headerHeight: 2 })
  expect(narrow).toContain("sample")
  expect(narrow).toContain("↻")
  expect(images(usageBar).length).toBeLessThan(4)
  t.resize(120, 34)
  await render()
  expect(images(usageBar)).toHaveLength(4)
  usageBar.usageEnabled = false
  await render()
  expect(images(usageBar)).toHaveLength(0)
  usageBar.usageEnabled = true
  setRendererCapabilities(t.renderer, { kitty_graphics: false })
  const fallback = await render()
  for (const symbol of ["✳ 89%", "∧ 30%", "◎ 7%", "⚇ 1%"]) expect(fallback).toContain(symbol)
  expect(images(usageBar)).toHaveLength(0)
})
