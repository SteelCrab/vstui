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

test("Antigravity and OpenCode reopen without falling back to the default agent", () => {
  const { store, layout } = fixture()
  layout.tabs[0]!.provider = "antigravity"
  layout.tabs[1]!.provider = "opencode"
  store.saveCurrent(layout)
  const saved = store.current()!
  const restored = new Conversations()
  restored.restore(saved.tabs, saved.active, () => undefined)
  expect(restored.chats.slice(0, 2).map(chat => chat.providerId)).toEqual(["antigravity", "opencode"])
  expect(restored.active.provider).toBe("OpenCode")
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
