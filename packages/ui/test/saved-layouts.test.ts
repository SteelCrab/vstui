import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Conversations } from "../src/agent-workspace"
import { ChatLayout } from "../src/chat-layout"
import { SavedLayouts, type SavedLayout } from "../src/saved-layouts"
import { resizeSplit, splitLeaf } from "../src/split-tree"
import { tempDir } from "./temp"

function fixture() {
  const root = tempDir("vstui-layouts-")
  const settings = join(root, "config", "settings.json")
  const directory = join(root, "config", "layouts")
  const store = new SavedLayouts(settings, root)
  const path = () => join(directory, readdirSync(directory)[0]!)
  const a = randomUUID()
  const b = randomUUID()
  const c = randomUUID()
  const tree = splitLeaf(splitLeaf({ tab: a }, a, b, "right"), b, c, "up")
  const layout: SavedLayout = {
    tabs: [{ id: a, provider: "codex" }, { id: b, provider: "claude" }, { id: c, provider: "custom" }],
    tree: resizeSplit(tree, c, 35), active: b, details: true, view: "git",
  }
  return { root, settings, directory, store, path, layout }
}

test("tab membership and agent selection survive reorder and restore without launching shells", () => {
  const { root, settings, store } = fixture()
  const sessions = new Conversations()
  const view = new ChatLayout(sessions, () => {})
  view.open(settings, root)
  view.track(false, "chat")
  const first = sessions.active
  sessions.addAgent("codex")
  view.started(first)
  const second = sessions.active
  first.shells.add(7, "sh", false)
  sessions.start("claude", undefined, true)
  view.started(second)
  const other = sessions.active
  sessions.moveTab(second, other)
  expect(sessions.chats).toEqual([first, second, other])
  view.track(false, "chat")
  view.flush()
  const layout = store.current()!
  const restored = new Conversations()
  restored.restore(layout.tabs, layout.active, () => undefined)
  expect(restored.tabs.map(agent => agent.layoutId)).toEqual([second.layoutId, other.layoutId])
  const [a, b, c] = restored.chats
  expect(a!.tab).toBe(b!.tab)
  expect(b!.tab).not.toBe(c!.tab)
  expect(b!.shells.list).toEqual([])
  layout.tabs[0]!.selectedAgent = randomUUID()
  expect(() => store.saveCurrent(layout)).toThrow("Invalid or unsafe layout storage")
})

test("an Antigravity and OpenCode split reopens without falling back to the configured provider", () => {
  const { root, settings, store } = fixture()
  const sessions = new Conversations()
  sessions.switchProvider("antigravity")
  const view = new ChatLayout(sessions, message => { throw new Error(message) })
  view.open(settings, root)
  view.track(false, "chat")
  view.divide("right", () => sessions.addAgent("opencode"))
  view.track(false, "chat")
  view.flush()
  const layout = store.current()!
  const restored = new Conversations()
  restored.restore(layout.tabs, layout.active, () => undefined)
  expect(restored.chats.map(chat => chat.providerId)).toEqual(["antigravity", "opencode"])
  expect(restored.active.provider).toBe("OpenCode")
  expect(restored.members(restored.active)).toHaveLength(2)
})

test("terminal tab titles survive renames and restarts without reviving shell processes", () => {
  const { root, settings, store } = fixture()
  const sessions = new Conversations()
  sessions.active.terminal = { id: 20 }
  const layout = new ChatLayout(sessions, message => { throw new Error(message) })
  layout.open(settings, root)
  layout.track(false, "chat")
  for (const name of ["Logs", "서버 로그"]) {
    sessions.active.customTitle = name
    layout.track(false, "chat")
    layout.flush()
    const current = store.current()!
    const next = new Conversations()
    next.restore(current.tabs, current.active, () => undefined)
    expect(next.active.title()).toBe(name)
    expect(next.active.terminal).toEqual({})
    current.tabs[0]!.terminalTitle = "bad\nline"
    expect(() => store.saveCurrent(current)).toThrow()
  }
})

test("a terminal pane restores its owning tab's selected agent without starting a process", () => {
  const { root, settings, store } = fixture()
  const sessions = new Conversations()
  const layout = new ChatLayout(sessions, message => { throw new Error(message) })
  layout.open(settings, root)
  layout.track(false, "chat")
  const first = sessions.active
  sessions.addAgent("codex")
  layout.started(first)
  const second = sessions.active
  layout.divide("down", () => {
    sessions.start("claude", undefined, true)
    sessions.active.terminal = { id: 7, owner: first.tab }
  }, true)
  const shell = sessions.active
  layout.track(false, "chat")
  layout.flush()
  expect(store.current()!.tabs.find(tab => tab.terminal)?.terminalOwner).toBe(second.layoutId)
  layout.select(first)
  layout.select(shell)
  layout.track(false, "chat")
  layout.flush()
  const saved = store.current()!
  expect(saved.tabs.find(tab => tab.terminal)?.terminalOwner).toBe(first.layoutId)
  const restored = new Conversations()
  restored.restore(saved.tabs, saved.active, () => undefined)
  expect(restored.active.layoutId).toBe(shell.layoutId)
  expect(restored.active.terminal?.id).toBeUndefined()
  expect(restored.tabs.map(agent => agent.layoutId)).toEqual([first.layoutId])
  expect(restored.active.workspaceTab).toBe(restored.tabs[0]!.tab)
  expect(restored.active.tab).not.toBe(restored.active.workspaceTab)

  const unrelated = { id: randomUUID(), provider: "claude" }
  sessions.restore([unrelated], unrelated.id, () => undefined)
  expect(sessions.chats).toContain(shell)
  expect(sessions.chats).toContain(first)
  expect(shell.workspaceTab).toBe(first.tab)
})

test("only a terminal can refer to a selected agent as its owner", () => {
  const { store, layout } = fixture()
  const [agent, sibling, terminal] = layout.tabs
  layout.active = terminal!.id
  sibling!.selectedAgent = agent!.id
  terminal!.terminal = true
  terminal!.terminalOwner = agent!.id
  store.saveCurrent(layout)
  for (const owner of [sibling!.id, terminal!.id, randomUUID(), 0, null]) {
    const tabs = [agent!, sibling!, { ...terminal!, terminalOwner: owner }]
    expect(() => store.saveCurrent({ ...layout, tabs } as SavedLayout)).toThrow("Invalid or unsafe layout storage")
  }
  const tabs = [agent!, { ...sibling!, terminalOwner: agent!.id }, terminal!]
  expect(() => store.saveCurrent({ ...layout, tabs })).toThrow("Invalid or unsafe layout storage")
  expect(store.current()).toEqual(layout)
})

test("a tab's own name is kept on the agent it shows and returns with the group", () => {
  const { store, layout } = fixture()
  const [agent, sibling, terminal] = layout.tabs
  sibling!.selectedAgent = agent!.id
  const named = { ...layout, active: agent!.id, tree: { tab: agent!.id }, tabs: [{ ...agent!, tabTitle: "Release" }, sibling!, terminal!] }
  store.saveCurrent(named)
  expect(store.current()!.tabs[0]!.tabTitle).toBe("Release")
  const restored = new Conversations()
  restored.restore(named.tabs, agent!.id, () => undefined)
  const shown = restored.chats.find(chat => chat.layoutId === agent!.id)!
  expect(shown.tab.customTitle).toBe("Release")
  expect(restored.tabTitle(shown)).toBe("Release")
  for (const patch of [
    [{ ...agent!, tabTitle: "bad\nname" }, sibling!, terminal!],
    [agent!, { ...sibling!, tabTitle: "Not shown" }, terminal!],
    [agent!, sibling!, { ...terminal!, terminal: true as const, tabTitle: "Shell" }],
  ]) expect(() => store.saveCurrent({ ...named, tabs: patch })).toThrow("Invalid or unsafe layout storage")
  expect(store.current()).toEqual(named)
})

test("the last workspace and named layouts survive reopening independently", () => {
  const { root, settings, directory, store, path, layout } = fixture()
  const other = new SavedLayouts(settings, root)
  expect(store.current()).toBeUndefined()
  expect(store.list()).toEqual([])
  store.remove("missing")
  expect(existsSync(directory)).toBe(false)
  store.saveCurrent(layout)
  const single: SavedLayout = { ...layout, tree: { tab: layout.active }, details: false, view: "chat" }
  other.save("  Review  ", layout)
  store.save("Focus", single)
  other.saveCurrent(single)
  expect(store.current()).toEqual(single)
  expect(store.list()).toEqual([{ name: "Review", layout }, { name: "Focus", layout: single }])
  store.save("Focus", layout)
  other.remove(" Review ")
  const reopened = new SavedLayouts(settings, root)
  expect(reopened.list()).toEqual([{ name: "Focus", layout }])
  expect(reopened.current()).toEqual(single)
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  expect(statSync(path()).mode & 0o777).toBe(0o600)
  expect(readdirSync(directory)).toHaveLength(1)
})

test("reopening restores hidden terminal-only and agent splits separately for each SSH host", () => {
  const { root, settings, store } = fixture()
  const remote = { host: "dev", path: root }
  const sessions = new Conversations()
  const layout = new ChatLayout(sessions, message => { throw new Error(message) })
  layout.open(settings, remote)
  layout.track(false, "chat")
  const first = sessions.active
  sessions.addTerminalPane(7)
  layout.started(first)
  layout.divide("right", () => sessions.addTerminalPane(8), true)
  const shell = sessions.active
  layout.tree = resizeSplit(layout.tree, shell.layoutId, 35)
  const split = layout.tree
  sessions.start("codex", undefined, true)
  layout.started(shell)
  const agent = sessions.active
  layout.divide("down", () => sessions.addAgent("claude"))
  const second = sessions.active
  const pair = layout.tree
  sessions.start("claude", undefined, true)
  layout.started(second)
  const active = sessions.active.layoutId
  layout.track(false, "chat")
  layout.flush()
  expect(store.current()).toBeUndefined()
  expect(new SavedLayouts(settings, { ...remote, host: "another" }).current()).toBeUndefined()
  expect(new SavedLayouts(settings, { ...remote, path: "/different" }).current()).toBeUndefined()
  const restored = new Conversations()
  const view = new ChatLayout(restored, message => { throw new Error(message) })
  const saved = view.open(settings, remote)!
  restored.restore(saved.tabs, saved.active, () => undefined)
  view.restore(saved)
  expect(restored.active.layoutId).toBe(active)
  expect(view.tree).toEqual({ tab: active })
  const byId = (id: string) => restored.chats.find(chat => chat.layoutId === id)!
  view.select(byId(first.layoutId))
  expect(view.tree).toEqual(split)
  expect(restored.active.layoutId).toBe(shell.layoutId)
  expect(restored.active.terminal?.id).toBeUndefined()
  expect(restored.terminalPanes(restored.active)).toHaveLength(2)
  view.select(byId(second.layoutId))
  expect(view.tree).toEqual(pair)
  expect(restored.active).toBe(byId(second.layoutId))
  expect(byId(agent.layoutId).tab).toBe(restored.active.tab)
})

test("a tab remembers live and inactive shell titles and selection without restoring a process", () => {
  const { root, settings, store } = fixture()
  const sessions = new Conversations()
  const layout = new ChatLayout(sessions, message => { throw new Error(message) })
  layout.open(settings, root)
  const first = sessions.active
  sessions.addAgent("codex")
  layout.started(first)
  layout.track(false, "chat")
  first.shells.add(1, "Build", false)
  first.shells.add(2, "Test", false)
  first.tab.restoredShells = ["Watch"]
  layout.track(false, "chat")
  layout.flush()
  const saved = store.current()!
  expect(saved.tabs[0]?.shells).toBeUndefined()
  expect(saved.tabs[1]).toMatchObject({ shells: ["Build", "Test", "Watch"], activeShell: 1 })
  const restored = new Conversations()
  restored.restore(saved.tabs, saved.active, () => undefined)
  const view = new ChatLayout(restored, message => { throw new Error(message) })
  view.open(settings, root)
  view.restore(saved)
  view.track(false, "chat")
  const { tab, shells } = restored.active
  expect(shells.list).toHaveLength(0)
  expect(tab.restoredShells).toEqual(["Build", "Test", "Watch"])
  expect(tab.restoredIndex).toBe(1)
  tab.restoredShells.splice(1, 1)
  tab.restoredIndex = 0
  shells.add(3, "Test", false)
  view.track(false, "chat")
  view.flush()
  expect(store.current()!.tabs[1]).toMatchObject({ shells: ["Test", "Build", "Watch"], activeShell: 0 })
})

test("invalid shell labels, indices and cross-tab hidden splits cannot overwrite saved work", () => {
  const { layout, store } = fixture()
  const [a, b, c] = layout.tabs
  layout.tree = { tab: layout.active }
  store.saveCurrent(layout)
  const first = { tree: { tab: a!.id }, active: a!.id }
  for (const hidden of [
    [first, first], [{ tree: layout.tree, active: layout.active }],
    [{ tree: splitLeaf(first.tree, a!.id, c!.id, "right"), active: a!.id }],
  ]) expect(() => store.saveCurrent({ ...layout, hidden })).toThrow()
  for (const patch of [
    { shells: ["bad\nname"], activeShell: 0 }, { shells: ["ok"], activeShell: 1 },
    { shells: ["ok"], activeShell: 0.5 }, { shells: ["ok"] }, { activeShell: 0 },
    { shells: ["ok"], activeShell: 0, selectedAgent: b!.id },
  ]) expect(() => store.saveCurrent({ ...layout, tabs: [{ ...a!, ...patch }, b!, c!] })).toThrow()
  expect(store.current()).toEqual(layout)
})

test("canonical project paths share storage only across aliases of the same project", () => {
  const { root, settings, directory, store, layout } = fixture()
  const alias = join(root, "alias")
  const project = join(root, "another")
  symlinkSync(root, alias)
  mkdirSync(project)
  store.saveCurrent(layout)
  expect(new SavedLayouts(settings, alias).current()).toEqual(layout)
  const another = new SavedLayouts(settings, project)
  expect(another.current()).toBeUndefined()
  another.save("Only here", layout)
  expect(store.list()).toEqual([])
  expect(readdirSync(directory)).toHaveLength(2)
  expect(() => new SavedLayouts("settings.json", root)).toThrow()
  expect(() => new SavedLayouts(settings, "relative")).toThrow()
})

test("both automatic and named saves only serialize layout metadata", () => {
  const { store, layout, path, root } = fixture()
  const extra = {
    ...layout, project: root, draft: "secret",
    tabs: layout.tabs.map(tab => ({ ...tab, accountId: "secret", command: "secret", entries: ["secret"] })),
  }
  store.saveCurrent(extra)
  store.save("Review", extra)
  const text = readFileSync(path(), "utf8")
  expect(text).not.toContain("secret")
  expect(text).not.toContain(root)
  expect(JSON.parse(text)).toEqual({ version: 1, current: layout, saved: [{ name: "Review", layout }] })
})

test("invalid names or layouts cannot replace a good file", () => {
  const { store, layout, path } = fixture()
  store.save("Review", layout)
  const original = readFileSync(path(), "utf8")
  for (const name of ["", " ", "x".repeat(65), "\nName", "a\x1bb", "x\u2028y"]) {
    expect(() => store.save(name, layout)).toThrow()
    expect(() => store.remove(name)).toThrow()
  }
  const active = layout.tabs[1]!
  for (const patch of [
    { tabs: [] }, { tabs: [...layout.tabs, active] }, { tabs: [...layout.tabs, { ...active, id: "a" }] },
    { tabs: [...layout.tabs, { id: randomUUID(), provider: "shell" }] }, { active: randomUUID() },
    { tabs: [...layout.tabs, ...Array.from({ length: 30 }, () => ({ id: randomUUID(), provider: "claude" }))] },
    { tree: { tab: layout.tabs[0]!.id } }, { tree: { ...layout.tree, ratio: 90 } },
  ]) {
    expect(() => store.saveCurrent({ ...layout, ...patch })).toThrow()
    expect(() => store.save("Review", { ...layout, ...patch })).toThrow()
  }
  expect(readFileSync(path(), "utf8")).toBe(original)
})

test("malformed, future or ambiguous files are never silently overwritten", () => {
  const { store, layout, path } = fixture()
  store.saveCurrent(layout)
  const file = path()
  for (const value of [
    null, [], { version: 2, saved: [] }, { version: 1, saved: null },
    { version: 1, saved: [{ name: "Review", layout }, { name: " Review ", layout }] },
    { version: 1, saved: [], current: { ...layout, view: "unknown" } },
    { version: 1, saved: [], current: { ...layout, details: "yes" } },
  ]) {
    const text = JSON.stringify(value)
    writeFileSync(file, text)
    expect(() => store.current()).toThrow()
    expect(() => store.saveCurrent(layout)).toThrow()
    expect(readFileSync(file, "utf8")).toBe(text)
  }
  writeFileSync(file, "{broken")
  expect(() => store.list()).toThrow()
})

test("shared or linked layout storage is rejected before updates", () => {
  const { root, store, directory, layout, path } = fixture()
  store.saveCurrent(layout)
  const file = path()
  const original = readFileSync(file, "utf8")
  chmodSync(directory, 0o755)
  expect(() => store.save("Review", layout)).toThrow()
  chmodSync(directory, 0o700)
  chmodSync(file, 0o644)
  expect(() => store.saveCurrent(layout)).toThrow()
  chmodSync(file, 0o600)
  linkSync(file, join(root, "alias"))
  expect(() => store.saveCurrent(layout)).toThrow()
  expect(readFileSync(file, "utf8")).toBe(original)

  const linked = fixture()
  mkdirSync(join(linked.root, "config"))
  symlinkSync(root, linked.directory)
  expect(() => linked.store.saveCurrent(layout)).toThrow()
})
