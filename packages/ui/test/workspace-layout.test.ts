import { afterEach, expect, test } from "bun:test"
import { BoxRenderable, ImageRenderable, type NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, ProjectHeader, UsageBar, WorkspaceNav, type WorkspaceAction } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, themeTemplate, userTheme } from "../src/color-theme"
import { themePresets, themeVariants } from "../src/theme-presets"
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
    body.flexDirection = nav.dockRows ? "column-reverse" : "row"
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

test("the question timeline follows scrolling, redraws on resize and opens from its whole rail", async () => {
  const { t, sessions, chat, actions, render } = await setup(true)
  const model = sessions.active
  for (let id = 1; id <= 32; id++) {
    model.begin(id, "question " + id, null, 0)
    model.apply(id, { type: "text", text: "answer " + id })
    model.apply(id, { type: "done", ok: true, stopped: false })
  }
  await render()
  const rail = () => images(chat).find(image => image.x === chat.x + chat.width - 3 && image.width === 3)
  const first = rail()!
  expect(first.height).toBe(20)
  expect(model.currentQuestion).toBe(31)
  const before = pixels(first)
  model.scroll(-9999)
  await render()
  expect(model.currentQuestion).toBe(0)
  expect(pixels(rail()!).equals(before)).toBe(false)
  await t.mockMouse.click(first.x + 2, first.y + 6)
  expect(actions).toEqual(["chatHistory"])
  model.jumpToQuestion(model.entries[10]!)
  t.resize(75, 17)
  await render()
  expect(model.currentQuestion).toBe(5)
  expect(rail()!.height).toBeLessThan(20)
  model.clear()
  await render()
  expect(rail()).toBeUndefined()
})

test("large windows enlarge the default sidebar while explicit user and theme sizes win", () => {
  const large = { width: 160, height: 40 }
  expect(appearance({}, large).iconSize).toBe(3)
  expect(appearance({}, { width: 159, height: 40 }).iconSize).toBe(2)
  expect(appearance({}, { width: 160, height: 39 }).iconSize).toBe(2)
  expect(appearance({ iconSize: 2 }, large).iconSize).toBe(2)
  applyTheme({ ...before, appearance: { iconSize: 4 } })
  expect(appearance({}, large).iconSize).toBe(4)
})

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

test("per-slot overrides leave the inherited styles of other icons intact", () => {
  applyTheme({ ...before, appearance: { iconStyle: "puppy", chatWidth: 104, iconStyles: { chat: "line", git: "cat" } } })
  const current = appearance({ showBranch: false, iconStyles: { chat: "duo" } })
  expect(current.iconStyles).toEqual({ chat: "duo", git: "cat" })
  expect(current.chatWidth).toBe(104)
  expect(current.showBranch).toBe(false)
})

test("the compact sidebar keeps padding clickable when the user changes icon size", async () => {
  const { nav, t, render, actions } = await setup(true)
  nav.count = 23
  for (const size of [2, 3, 4]) {
    const frame = await render(size === 2 ? {} : { iconSize: size })
    expect(nav.width).toBe(2 * size + 4)
    expect(frame).toContain("23")
    const icons = images(nav)
    expect(icons).toHaveLength(7)
    expect(icons.slice(0, 6).every(icon => icon.width === size * 2 && icon.height === size)).toBe(true)
    const gear = icons[6]!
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

test("Host appears before the pinned item for five-action orders and supports explicit placement and a remote hint", async () => {
  const legacy = ["git", "new", "chats", "menu", "chat"] as const
  expect(appearance({ iconOrder: legacy }).iconOrder).toEqual(["git", "new", "chats", "menu", "host", "chat"])
  expect(legacy).toHaveLength(5)
  const order = ["host", ...legacy] as const
  const { nav, t, render, actions } = await setup(true)
  const prefs = { iconOrder: order, iconStyles: { host: "duo" } }
  expect(appearance(prefs).iconOrder).toEqual(order)
  await render(prefs)
  const [host] = images(nav).sort((a, b) => a.y - b.y)
  if (!host) throw new Error("Missing Host icon")
  await t.mockMouse.moveTo(1, host.y)
  await render(prefs)
  expect(nav.hint).toContain("Remote-SSH")
  nav.host = "workbox"
  await render(prefs)
  expect(nav.hint).toContain("workbox")
  await t.mockMouse.click(1, host.y)
  expect(actions).toEqual(["host"])
  t.resize(40, 5)
  await render()
  await t.mockMouse.click(1, 4)
  expect(actions).toEqual(["host", "menu"])
  t.resize(5, 10)
  await render({ toolbar: "dock" })
  await t.mockMouse.click(4, 9)
  expect(actions).toEqual(["host", "menu", "menu"])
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
  const findStrip = () => images(chat).find(image => image.width > 20 && image.width < 60 && image.height === 2)
  await render()
  const hint = images(chat).find(image => image.width > 60 && image.height === 2)
  expect(hint?.source).toBeTruthy()
  const title = images(chat).find(image => image.width >= 42 && image.height === 3)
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
  expect(hint?.source).toBeFalsy()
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

test("the footer offers a new vstui before the branch and says less in a narrow window", async () => {
  const { usageBar, t, render, actions } = await setup()
  const row = async () => (await render()).split("\n")[usageBar.y]!
  const full = "↑ vstui 1.2.3 · Update Now"
  expect(await row()).not.toContain("vstui")
  usageBar.update = [full, "↑ vstui 1.2.3"]
  t.resize(60, 17)
  const line = await row()
  expect(line).toContain(full)
  expect(line.indexOf("main")).toBeGreaterThan(line.indexOf(full) + full.length)
  await t.mockMouse.click(line.indexOf(full), usageBar.y)
  await t.mockMouse.click(line.indexOf("main"), usageBar.y)
  expect(actions).toEqual(["updateNow", "git"])
  // The hint of another button takes the room of the branch, not of the label.
  await t.mockMouse.moveTo(line.indexOf("↻"), usageBar.y)
  const over = await row()
  expect(over).toContain(full)
  expect(over).toContain("Refresh")
  expect(over).not.toContain("main")
  t.resize(40, 17)
  const short = await row()
  expect(short).toContain("↑ vstui 1.2.3")
  expect(short).not.toContain("Update Now")
  expect(short).toContain("Usage")
  t.resize(30, 17)
  expect(await row()).not.toContain("vstui")
})

test("context percentage and microphone use separate click targets and absent limits never imply zero", async () => {
  const { t, chat, render, actions, sessions } = await setup()
  sessions.active.contextUsage = { used: 20250, limit: 81000 }
  const frame = (await render()).split("\n")
  const y = frame.findIndex(line => line.includes("25%"))
  expect(y).toBeGreaterThanOrEqual(0)
  const x = frame[y]!.indexOf("25%")
  const mic = frame[y]!.indexOf("◉")
  expect(mic).toBeGreaterThan(x + 2)
  await t.mockMouse.click(x + 2, y)
  await t.mockMouse.click(mic, y)
  expect(actions).toEqual(["chatContext", "voice"])
  expect(chat.anchor("chatContext").width).toBe(9)
  sessions.active.contextUsage = { used: 20250 }
  expect(await render()).toContain("20k")
  sessions.active.contextUsage = { used: 20250, turnOnly: true }
  const fallback = await render()
  expect(fallback).not.toContain("%")
  expect(fallback).toContain("◌")
  expect(chat.anchor("chatContext").width).toBe(5)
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
  expect(original).toHaveLength(7)
  const mascot = pixels(images(chat).find(image => image.width === 10 && image.height === 3)!)
  const mixed = { iconStyles: { chat: "puppy", git: "line", mark: "puppy" } }
  await render(mixed)
  expect(images(nav).map((image, i) => pixels(image).equals(original[i]!))).toEqual([true, true, false, false, true, true, true])
  expect(pixels(images(chat).find(image => image.width === 10 && image.height === 3)!).equals(mascot)).toBe(false)
  await render({ iconStyle: "folded" })
  expect(images(nav).map((image, i) => pixels(image).equals(original[i]!))).toEqual([false, false, false, false, false, false, true])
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
  expect(puppy).not.toContain("▛╷ ▜")
  expect(puppy).toContain("─┼─")
  expect(puppy).not.toContain("▄████▄")
  expect(await render({ iconStyle: "puppy", animateMascot: false })).toContain("▄████▄")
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
  const { header, usageBar, t, actions, render } = await setup(true)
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
  expect(images(header).some(image => image.width > 4 && image.height === 2)).toBe(true)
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

test("Dock is an optional toolbar position in themes and settings", () => {
  expect(appearance().toolbar).toBe("top")
  expect(parseAppearance({ toolbar: "dock" })).toEqual({ toolbar: "dock" })
  applyTheme({ ...before, appearance: { toolbar: "dock" } })
  expect(appearance().toolbar).toBe("dock")
  expect(appearance({ toolbar: "center" }).toolbar).toBe("center")
})

test("the floating bottom Dock keeps its eight hit targets aligned with the capsule, regardless of custom order", async () => {
  const { t, nav, header, chat, usageBar, render, actions } = await setup(true)
  nav.count = 23
  const dock = { toolbar: "dock", iconSize: 3, iconOrder: ["git", "new", "chat", "menu", "chats"], iconStyles: { new: "folded" } }
  await render(dock)
  const [capsule] = images(nav)
  if (!capsule) throw new Error("Missing Dock capsule")
  expect(images(nav)).toHaveLength(1)
  expect([nav.columns, nav.dockRows, nav.width, nav.y]).toEqual([0, 5, 120, 29])
  expect([header.x, chat.x, chat.width]).toEqual([0, 0, 120])
  expect(usageBar.y + usageBar.height).toBe(nav.y)
  expect([capsule.x, capsule.y, capsule.width, capsule.height]).toEqual([24, 29, 72, 5])
  const source = capsule.source
  const copy = pixels(capsule)
  await render(dock)
  expect(capsule.source).toBe(source)
  await t.mockMouse.click(2, 31)
  await t.mockMouse.click(76, 31)
  await t.mockMouse.moveTo(32, 31, { delayMs: 10 })
  await render(dock)
  expect(nav.hint).toBe("Git")
  expect(pixels(capsule).equals(copy)).toBe(false)
  for (const x of [31, 39, 47, 55, 63, 71, 81, 89]) await t.mockMouse.click(x, 31)
  expect(actions).toEqual(["git", "new", "chat", "menu", "host", "tree", "settings", "chats"])
  await t.mockMouse.moveTo(71, 31, { delayMs: 10 })
  await render(dock)
  expect(nav.hint).toBe("Explorer")
  nav.page = "tree"
  nav.pickerBottom = nav.y + 1
  const frame = await render(dock)
  const row = frame.split("\n")[31]!
  expect(frame).toContain("23")
  expect(row[71]).toBe(iconSet(undefined).glyph.explorer)
  expect(row[75]).toBe("│")
  expect(frame.split("\n")[33]![71]).toBe("●")
  expect(images(nav)).toHaveLength(0)
  nav.pickerBottom = 0
  await render({ iconSize: 3 })
  expect(nav.dockRows).toBe(0)
  expect(chat.x).toBe(nav.width)
  expect(nav.height).toBe(34)
  expect(images(nav)).toHaveLength(7)
})

test("the narrow text-only Dock stays on the bottom with a selected page, settings and a separator", async () => {
  const { t, nav, render, actions } = await setup()
  t.resize(28, 10)
  nav.page = "review"
  const frame = await render({ toolbar: "dock", iconSize: 4, iconGap: 5 })
  expect([nav.width, nav.height, nav.y]).toEqual([28, 1, 9])
  const row = frame.split("\n")[9]!
  expect(row[10]).toBe("●")
  expect(row[14]).toBe("▣")
  expect(row[17]).toBe(iconSet(undefined).glyph.explorer)
  expect(row[19]).toBe("│")
  expect(row[21]).toBe("⚙")
  for (const x of [2, 5, 8, 11, 14, 17, 21, 24]) await t.mockMouse.click(x, 9)
  expect(actions).toEqual(["new", "chats", "chat", "git", "host", "tree", "settings", "menu"])
})

test("Dock sizing and alignment move its buttons without changing the sidebar", async () => {
  const { t, nav, render, actions } = await setup(true)
  const options = { iconSize: 2, iconGap: 2, dockSize: 4, dockGap: 0 }
  applyTheme({ ...before, appearance: { toolbar: "dock", dockAlign: "left" } })
  for (const [dockAlign, left] of [[undefined, 0], ["center", 20], ["right", 40]] as const) {
    await render({ ...options, dockAlign })
    const [dock] = images(nav)
    if (!dock) throw new Error("Missing Dock")
    expect([dock.x, dock.y, dock.width, dock.height]).toEqual([left, 28, 80, 6])
    await t.mockMouse.click(left + 8, 31)
    await t.mockMouse.click(left + 54, 31)
    await t.mockMouse.click(left + 63, 31)
    expect(actions.splice(0)).toEqual(["new", "tree", "settings"])
  }
  await render({ ...options, toolbar: "bottom" })
  const buttons = images(nav)
  expect([buttons[0]!.height, buttons[1]!.y - buttons[0]!.y]).toEqual([2, 4])
  expect(parseAppearance({ dockSize: 1, dockGap: 6, dockAlign: "top", sidebarPosition: "dock" })).toEqual({})
})

test("Liquid Glass tints inactive Dock tiles alike and keeps custom artwork on its own button", async () => {
  const { nav, render } = await setup(true)
  const dock = { toolbar: "dock", iconStyle: "line", dockSize: 3 }
  await render(dock)
  const normal = pixels(images(nav)[0]!)
  const glass = { ...before, workspace: { ...before.workspace, accent: "#6d3aa2", glass: "#ffffff" } }
  applyTheme(glass)
  await render(dock)
  const image = images(nav)[0]!
  const original = pixels(image)
  expect(original.equals(normal)).toBe(false)
  const sample = (cell: number) => {
    const offset = (48 * image.width * 18 + cell * 18) * 4
    return original.subarray(offset, offset + 3).toString("hex")
  }
  expect(new Set([7, 15, 31, 39, 47, 57, 65].map(sample)).size).toBe(1)
  expect(sample(23)).not.toBe(sample(7))
  // The front bubble has three white dots. A custom chat glyph replaces them.
  const dots = (source: Buffer) => [396, 406, 416].map(x => {
    const offset = (72 * image.width * 18 + x) * 4
    return source.subarray(offset, offset + 3).every(channel => channel > 245)
  })
  expect(dots(original)).toEqual([true, true, true])
  const artwork = Array<string>(16).fill("########........")
  applyTheme({ ...glass, icons: { chat: artwork } })
  await render(dock)
  expect(dots(pixels(image))).not.toEqual([true, true, true])
  applyTheme({ ...glass, icons: { new: artwork } })
  await render(dock)
  const changed = pixels(image)
  expect(changed.equals(original)).toBe(false)
  const stride = image.width * 18 * 4
  for (let start = 11 * 18 * 4; start < original.length; start += stride) {
    const end = start + stride - 11 * 18 * 4
    if (!changed.subarray(start, end).equals(original.subarray(start, end))) throw new Error("A different tile changed")
  }
})

test("Dock follows the active palette including grayscale glass, shadows, glyphs, hover and badges", async () => {
  const { t, nav, render } = await setup(true)
  const dock = { toolbar: "dock", dockSize: 3 }
  nav.count = 23
  for (const mode of ["light", "dark"] as const) {
    const preset = themePresets(mode).find(p => p.name.startsWith("Liquid Glass"))!
    const variants = themeVariants(themeTemplate(userTheme("", preset)), "line")
    for (const name of ["Black", "Gray", "Lilac"]) {
      const variant = variants.find(v => v.name.endsWith(" · " + name))!
      applyTheme(loadTheme(userTheme("", variant)))
      await render(dock)
      const [image] = images(nav)
      if (!image) throw new Error("Missing Dock")
      await t.mockMouse.moveTo(image.x + 7, image.y + 2)
      await render(dock)
      const rgba = pixels(image)
      let gray = true
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) {
          gray = false
          break
        }
      }
      expect(gray).toBe(name !== "Lilac")
      // Center of the active dot, in the gap under the active chat button.
      const dot = (149 * image.width * 18 + 23 * 18) * 4
      expect("#" + rgba.subarray(dot, dot + 3).toString("hex")).toBe(variant.colors["vstui.accent"])
    }
  }
})

test("the Game launcher respects user overrides and keeps custom welcome artwork", async () => {
  const { render, chat, t, actions } = await setup(true)
  expect(appearance().showGames).toBe(false)
  expect(parseAppearance({ showGames: "true" })).toEqual({})
  const preset = themePresets("light").find(p => p.appearance.showGames)!
  applyTheme(loadTheme(userTheme("", preset)))
  const frame = await render()
  const lines = frame.split("\n")
  const y = lines.findIndex(row => row.includes("Mini Games   F2"))
  expect(y).toBeGreaterThan(6)
  const x = lines[y]!.indexOf("Mini Games")
  await t.mockMouse.click(x + 5, y - 4)
  expect(actions).toEqual(["games"])
  expect(chat.animationFps).toBeUndefined()
  expect(await render({ showGames: false })).not.toContain("Mini Games")
  expect(await render({ iconStyles: { mark: "puppy" } })).not.toContain("Mini Games")
  expect(chat.animationFps).toBeDefined()
  expect(await render()).toContain("Mini Games")
  expect(chat.animationFps).toBeUndefined()
})
