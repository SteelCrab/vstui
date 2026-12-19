import { afterEach, describe, expect, test } from "bun:test"
import type { SettingSchema, SettingsLayer, SettingsState, SettingValue } from "@vstui/protocol"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import type { KeyInput } from "../src/keymap"
import { formatValue, parseValue, SettingsModel, SettingsView, type SettingsEvents } from "../src/settings-view"
import { wrap } from "../src/draw"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

const SCHEMA: SettingSchema[] = [
  {
    key: "editor.tabSize",
    title: "Tab Size",
    group: "Editor",
    description: "The columns a tab character takes.",
    kind: { type: "integer", min: 1, max: 16 },
    default: 4,
    userOnly: false,
  },
  { key: "editor.insertSpaces", title: "Insert Spaces", group: "Editor", description: "Spaces instead of tabs.", kind: { type: "boolean" }, default: true, userOnly: false },
  {
    key: "editor.lineNumbers",
    title: "Line Numbers",
    group: "Editor",
    description: "Show line numbers.",
    kind: { type: "enum", options: ["on", "off"] },
    default: "on",
    userOnly: false,
  },
  { key: "files.exclude", title: "Exclude", group: "Files", description: "Glob patterns to hide.", kind: { type: "globs" }, default: ["**/.git"], userOnly: false },
  {
    key: "workbench.sideBar.width",
    title: "Side Bar Width",
    group: "Workbench",
    description: "The width of the sidebar in columns.",
    kind: { type: "integer", min: 20, max: 80 },
    default: 28,
    userOnly: false,
  },
]

type Values = Record<string, SettingValue>

function layer(path: string, values: Values = {}, errors: string[] = []): SettingsLayer {
  return { path, values, errors }
}

function state(user: Values | null = {}, workspace: Values = {}, errors: { user?: string[]; workspace?: string[] } = {}): SettingsState {
  const effective: Values = {}
  for (const s of SCHEMA) effective[s.key] = workspace[s.key] ?? user?.[s.key] ?? s.default
  return {
    schema: SCHEMA,
    user: user ? layer("/home/u/.config/vstui/settings.json", user, errors.user) : null,
    workspace: layer("/w/.vstui/settings.json", workspace, errors.workspace),
    workspaceBase: null,
    effective,
  }
}

function model(s: SettingsState = state()): SettingsModel {
  const m = new SettingsModel()
  m.setState(s)
  m.field = "list"
  return m
}

/** Selects the row of `title`. */
function select(m: SettingsModel, title: string): void {
  m.selected = m.rows().findIndex((r) => r.kind === "setting" && r.schema.title === title)
  if (m.selected < 0) throw new Error(`${title} is not a row`)
}

function labels(m: SettingsModel): string[] {
  return m.rows().map((r) => (r.kind === "group" ? `# ${r.title}` : r.kind === "errors" ? `! ${r.count}` : r.kind === "note" ? `i ${r.text}` : r.schema.title))
}

describe("SettingsModel rows", () => {
  test("settings come grouped in schema order", () => {
    expect(labels(model())).toEqual(["# Editor", "Tab Size", "Insert Spaces", "Line Numbers", "# Files", "Exclude", "# Workbench", "Side Bar Width"])
  })

  test("the errors of the shown file come first", () => {
    const m = model(state({}, {}, { user: ["a", "b"], workspace: ["c"] }))
    expect(labels(m)[0]).toBe("! 2")
    m.key(key("tab"))
    expect(labels(m)[0]).toBe("! 1")
    expect(labels(model(state({}, {}, { workspace: ["c"] })))[0]).toBe("# Editor")
  })

  test("the query filters by title, key and description, ignoring case", () => {
    const m = model()
    m.query.set("TAB")
    expect(labels(m)).toEqual(["# Editor", "Tab Size", "Insert Spaces"])
    m.query.set("sidebar")
    expect(labels(m)).toEqual(["# Workbench", "Side Bar Width"])
    m.query.set("glob pat")
    expect(labels(m)).toEqual(["# Files", "Exclude"])
  })

  test("a row is modified only when the shown file sets it", () => {
    const m = model(state({ "editor.tabSize": 2 }))
    const row = () => m.rows().find((r) => r.kind === "setting" && r.schema.key === "editor.tabSize")!
    expect(row()).toMatchObject({ value: 2, modified: true })
    m.key(key("tab"))
    expect(m.scope).toBe("workspace")
    expect(row()).toMatchObject({ value: 2, modified: false })
  })

  test("the Workspace tab says which file it writes; .vscode/settings.json values are inherited", () => {
    const s = { ...state({ "editor.tabSize": 8, "editor.insertSpaces": false }), workspaceBase: layer("/w/.vscode/settings.json", { "editor.tabSize": 2 }) }
    const m = model(s)
    expect(labels(m)[0]).toBe("# Editor")
    m.key(key("tab"))
    expect(labels(m).slice(0, 2)).toEqual(["i Writes to .vstui/settings.json", "# Editor"])
    const row = (k: string) => m.rows().find((r) => r.kind === "setting" && r.schema.key === k)
    expect(row("editor.tabSize")).toMatchObject({ value: 2, modified: false })
    expect(row("editor.insertSpaces")).toMatchObject({ value: false, modified: false })
    m.selected = 0
    expect(m.key(key("return"))).toBeNull()
    // A search lists settings only.
    m.query.set("tab")
    expect(labels(m)[0]).toBe("# Editor")
    m.query.set("")
    const vscode = model({ ...state(), workspace: layer("/w/.vscode/settings.json") })
    vscode.key(key("tab"))
    expect(labels(vscode)[0]).toBe("i Writes to .vscode/settings.json")
    const broken = model({ ...state({}, {}, { workspace: ["x"] }) })
    broken.key(key("tab"))
    expect(labels(broken).slice(0, 2)).toEqual(["! 1", "i Writes to .vstui/settings.json"])
  })

  test("a new state keeps the selection on the same setting", () => {
    const m = model()
    select(m, "Exclude")
    m.setState(state({}, {}, { user: ["x"] }))
    expect(m.rows()[m.selected]).toMatchObject({ kind: "setting", schema: { title: "Exclude" } })
  })
})

describe("SettingsModel keys", () => {
  test("enter on a boolean sets the other value in the shown file", () => {
    const m = model(state({ "editor.insertSpaces": false }))
    select(m, "Insert Spaces")
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "editor.insertSpaces", value: true })
    m.key(key("tab"))
    select(m, "Insert Spaces")
    expect(m.key(key("space"))).toEqual({ kind: "set", scope: "workspace", key: "editor.insertSpaces", value: true })
  })

  test("left and right cycle an enum", () => {
    const m = model()
    select(m, "Line Numbers")
    expect(m.key(key("right"))).toEqual({ kind: "set", scope: "user", key: "editor.lineNumbers", value: "off" })
    expect(m.key(key("left"))).toEqual({ kind: "set", scope: "user", key: "editor.lineNumbers", value: "off" })
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "editor.lineNumbers", value: "off" })
  })

  test("enter on an integer edits it; enter applies a valid number", () => {
    const m = model()
    select(m, "Tab Size")
    expect(m.key(key("return"))).toBeNull()
    expect(m.field).toBe("edit")
    expect(m.edit.text).toBe("4")
    m.key(key("backspace"))
    m.key(key("9"))
    m.key(key("9"))
    expect(m.key(key("return"))).toEqual({ kind: "invalid", message: "Tab Size must be an integer from 1 to 16." })
    expect(m.field).toBe("edit")
    m.edit.set("8")
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "editor.tabSize", value: 8 })
    expect(m.field).toBe("list")
  })

  test("globs are edited as comma-separated text", () => {
    const m = model()
    select(m, "Exclude")
    m.key(key("return"))
    expect(m.edit.text).toBe("**/.git")
    m.edit.set(" out, *.log ,")
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "files.exclude", value: ["out", "*.log"] })
  })

  test("escape leaves the edit without a change", () => {
    const m = model()
    select(m, "Tab Size")
    m.key(key("return"))
    expect(m.key(key("escape"))).toBeNull()
    expect(m.field).toBe("list")
  })

  test("backspace resets a set setting and says when it is not set", () => {
    const m = model(state({ "editor.tabSize": 2 }))
    select(m, "Tab Size")
    expect(m.key(key("backspace"))).toEqual({ kind: "set", scope: "user", key: "editor.tabSize", value: null })
    m.key(key("tab"))
    select(m, "Tab Size")
    expect(m.key(key("delete"))).toEqual({ kind: "notSet", message: "Tab Size is not set in Workspace settings." })
  })

  test("enter on the errors row opens the file", () => {
    const m = model(state({}, {}, { user: ["x"] }))
    m.selected = 0
    expect(m.key(key("return"))).toEqual({ kind: "openFile", scope: "user" })
  })

  test("without user settings the scope stays on the workspace", () => {
    const m = model(state(null))
    expect(m.scope).toBe("workspace")
    m.key(key("tab"))
    expect(m.scope).toBe("workspace")
  })

  test("up and down move between settings, the query and back", () => {
    const m = new SettingsModel()
    m.setState(state())
    expect(m.field).toBe("query")
    m.key(key("down"))
    expect(m.field).toBe("list")
    expect(m.rows()[m.selected]).toMatchObject({ schema: { title: "Tab Size" } })
    m.key(key("down"))
    m.key(key("down"))
    m.key(key("down"))
    expect(m.rows()[m.selected]).toMatchObject({ schema: { title: "Exclude" } })
    for (let i = 0; i < 5; i++) m.key(key("up"))
    expect(m.field).toBe("query")
  })

  test("escape in the query closes; typing in the list searches", () => {
    const m = new SettingsModel()
    m.setState(state())
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
    m.field = "list"
    m.key(key("w"))
    expect(m.field as string).toBe("query")
    expect(m.query.text).toBe("w")
  })
})

describe("values", () => {
  const [tabSize, insertSpaces, , exclude] = SCHEMA as [SettingSchema, SettingSchema, SettingSchema, SettingSchema]

  test("formatValue", () => {
    expect(formatValue(tabSize, 4)).toBe("4")
    expect(formatValue(insertSpaces, true)).toBe("✓")
    expect(formatValue(insertSpaces, false)).toBe("✗")
    expect(formatValue(exclude, ["a"])).toBe("1 glob")
    expect(formatValue(exclude, ["a", "b"])).toBe("2 globs")
  })

  test("parseValue", () => {
    expect(parseValue(tabSize, " 8 ")).toEqual({ value: 8 })
    expect(parseValue(tabSize, "8.5")).toEqual({ error: "Tab Size must be an integer from 1 to 16." })
    expect(parseValue(tabSize, "")).toEqual({ error: "Tab Size must be an integer from 1 to 16." })
    expect(parseValue(exclude, "a,,b")).toEqual({ value: ["a", "b"] })
    expect(parseValue(exclude, "")).toEqual({ value: [] })
  })

  test("wrap breaks at spaces and cuts long words", () => {
    expect(wrap("one two three", 7)).toEqual(["one two", "three"])
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"])
    expect(wrap("", 4)).toEqual([])
  })
})

describe("string settings", () => {
  const path: SettingSchema = {
    key: "agents.claude.path",
    title: "Claude Path",
    group: "Agents",
    description: "The Claude Code program.",
    kind: { type: "string" },
    default: "claude",
    userOnly: true,
  }
  const provider: SettingSchema = {
    key: "agents.provider",
    title: "Provider",
    group: "Agents",
    description: "The agent.",
    kind: { type: "enum", options: ["claude", "custom"] },
    default: "claude",
    userOnly: true,
  }
  const command: SettingSchema = {
    key: "agents.customCommand",
    title: "Custom Command",
    group: "Agents",
    description: "The program and its arguments.",
    kind: { type: "stringList" },
    default: [],
    userOnly: false,
  }

  function stringModel(user: Values = {}): SettingsModel {
    const m = new SettingsModel()
    const effective = { "agents.claude.path": "claude", "agents.customCommand": [], "agents.provider": "claude", ...user }
    m.setState({ schema: [path, command, provider], user: layer("/u/settings.json", user), workspace: layer("/w/settings.json"), workspaceBase: null, effective })
    m.field = "list"
    return m
  }

  test("formatValue shows the text and counts the items", () => {
    expect(formatValue(path, "claude")).toBe("claude")
    expect(formatValue(path, "")).toBe('""')
    expect(formatValue(command, [])).toBe("0 items")
    expect(formatValue(command, ["sh", "-c"])).toBe("2 items")
  })

  test("parseValue trims text and splits a list at commas", () => {
    expect(parseValue(path, " /opt/bin/claude ")).toEqual({ value: "/opt/bin/claude" })
    expect(parseValue(path, "")).toEqual({ value: "" })
    expect(parseValue(command, "sh, -c ,, ./agent.sh")).toEqual({ value: ["sh", "-c", "./agent.sh"] })
  })

  test("enter edits a string with its text; enter applies it", () => {
    const m = stringModel()
    select(m, "Claude Path")
    expect(m.key(key("return"))).toBeNull()
    expect(m.field).toBe("edit")
    expect(m.edit.text).toBe("claude")
    m.edit.set("/opt/claude")
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "agents.claude.path", value: "/opt/claude" })
    expect(m.field).toBe("list")
  })

  test("a user-only setting cannot be changed in the Workspace tab", () => {
    const m = stringModel()
    m.key(key("tab"))
    expect(m.scope).toBe("workspace")
    select(m, "Claude Path")
    const refused = (title: string) => ({ kind: "invalid" as const, message: `${title} can only be set in User settings.` })
    expect(m.key(key("return"))).toEqual(refused("Claude Path"))
    expect(m.field).toBe("list")
    expect(m.key(key("backspace"))).toEqual(refused("Claude Path"))
    select(m, "Provider")
    expect(m.key(key("right"))).toEqual(refused("Provider"))
    expect(m.key(key("return"))).toEqual(refused("Provider"))
  })

  test("a list with an item that holds a comma is not opened for editing", () => {
    const m = stringModel({ "agents.customCommand": ["sh", "-c", "echo a, b"] })
    select(m, "Custom Command")
    expect(m.key(key("return"))).toEqual({ kind: "invalid", message: "This list has an item with a comma. Edit it in settings.json." })
    expect(m.field).toBe("list")
  })

  test("a list of strings is edited as comma-separated text", () => {
    const m = stringModel()
    select(m, "Custom Command")
    m.key(key("return"))
    expect(m.edit.text).toBe("")
    m.edit.set("sh, ./fake.sh")
    expect(m.key(key("return"))).toEqual({ kind: "set", scope: "user", key: "agents.customCommand", value: ["sh", "./fake.sh"] })
  })
})

describe("SettingsView", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    await t?.dispose()
    t = null
  })

  async function view(s: SettingsState, height = 20): Promise<{ t: TestRendererSetup; m: SettingsModel; calls: string[] }> {
    t = await createTestRenderer({ width: 40, height })
    const m = new SettingsModel()
    m.setState(s)
    const calls: string[] = []
    const events: SettingsEvents = {
      focus: (field) => calls.push(`focus ${field}`),
      scope: (scope) => calls.push(`scope ${scope}`),
      row: (index) => calls.push(`row ${index}`),
      value: (index) => calls.push(`value ${index}`),
    }
    const v = new SettingsView(t.renderer, m, events)
    v.width = 32
    v.visible = true
    v.hasFocus = true
    t.renderer.root.add(v)
    await t.renderOnce()
    return { t, m, calls }
  }

  test("draws the title, the search field, the scopes and the settings", async () => {
    const { t } = await view(state({ "editor.tabSize": 2 }))
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]).toContain("Advanced Settings")
    expect(rows[1]).toContain("Search settings")
    expect(rows[2]).toContain("User")
    expect(rows[2]).toContain("Workspace")
    expect(rows[3]).toContain("▾ Editor")
    expect(rows[4]).toMatch(/^▎ Tab Size\s+2 /)
    expect(rows[5]).toMatch(/^ {2}Insert Spaces\s+✓ /)
    expect(rows[8]).toMatch(/Exclude\s+1 glob /)
  })

  test("Kitty keeps advanced settings centered, with clickable rows, back and close buttons", async () => {
    t = await createTestRenderer({ width: 112, height: 42 })
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const m = model()
    const clicks: string[] = []
    const popup = new SettingsView(t.renderer, m, {
      close: back => clicks.push(back ? "back" : "close"),
      focus: field => clicks.push(field),
      scope: scope => clicks.push(scope),
      row: index => clicks.push("row " + index),
      value: index => clicks.push("value " + index),
    }, true)
    t.renderer.root.add(popup)
    popup.open()
    const box = popup.place(112, 42)
    expect(box).toEqual({ left: 14, top: 2, width: 84, height: 38 })
    await t.renderOnce()
    await t.renderOnce()
    const card = popup.getChildren().find(child => child instanceof ImageRenderable)
    if (!(card instanceof ImageRenderable) || !card.source) throw new Error("No advanced settings image")
    const original = card.source as NativeImage
    expect(original.raw("rgba8").width).toBe(box.width * 18)
    await t.renderOnce()
    expect(card.source).toBe(original)
    await t.mockMouse.click(box.left + 8, box.top + 3)
    await t.mockMouse.click(box.left + 17, box.top + 4)
    await t.mockMouse.click(box.left + 8, box.top + 9)
    await t.mockMouse.click(box.left + 3, box.top + 1)
    await t.mockMouse.click(box.left + box.width - 3, box.top + 1)
    expect(clicks).toEqual(["query", "workspace", "value 1", "back", "close"])
    m.paste("tab size")
    await t.renderOnce()
    expect(card.source).not.toBe(original)
    t.resize(38, 15)
    popup.place(38, 15)
    await t.renderOnce()
    expect(card.source).toBeUndefined()
    expect(t.captureCharFrame()).toContain("tab size")
  })

  test("the bottom shows the key and description of the selected setting", async () => {
    const { t, m } = await view(state())
    m.field = "list"
    select(m, "Side Bar Width")
    await t.renderOnce()
    const rows = t.captureCharFrame().split("\n")
    expect(rows[15]).toContain("─")
    expect(rows[16]).toContain("workbench.sideBar.width")
    expect(rows[17]).toContain("The width of the sidebar in")
    expect(rows[18]).toContain("columns.")
  })

  test("a description longer than three lines ends with an ellipsis", async () => {
    const long = { ...state(), schema: SCHEMA.map((s) => (s.key === "editor.tabSize" ? { ...s, description: "word ".repeat(40) } : s)) }
    const { t, m } = await view(long)
    m.field = "list"
    select(m, "Tab Size")
    await t.renderOnce()
    const rows = t.captureCharFrame().split("\n")
    expect(rows[19]!.trimEnd()).toEndWith("…")
  })

  test("the edit field shows in the bottom while editing", async () => {
    const { t, m } = await view(state())
    m.field = "list"
    select(m, "Tab Size")
    m.key(key("return"))
    await t.renderOnce()
    expect(t.captureCharFrame().split("\n")[17]).toContain("Value: 4")
  })

  test("a file with errors shows them first, and the selected errors row shows them without the path", async () => {
    const { t, m } = await view(state({}, {}, { user: ["/home/u/.config/vstui/settings.json: line 1, column 2: bad"] }), 20)
    expect(t.captureCharFrame().split("\n")[3]).toContain("⚠ 1 error in settings.json")
    m.field = "list"
    m.selected = 0
    await t.renderOnce()
    const rows = t.captureCharFrame().split("\n")
    expect(rows[16]).toContain("line 1, column 2: bad")
    expect(rows.join("\n")).not.toContain("/home/u")
  })

  test("the selected note of the Workspace tab explains which file gets changes", async () => {
    const { t, m } = await view(state())
    m.field = "list"
    m.key(key("tab"))
    m.selected = 0
    await t.renderOnce()
    const frame = t.captureCharFrame()
    expect(frame.split("\n")[3]).toContain("Writes to .vstui/settings")
    expect(frame).toContain("is no .vstui one.")
  })

  test("the errors row fits a sidebar of 28 columns", async () => {
    const { t } = await view(state({}, {}, { user: ["x"] }))
    const v = t.renderer.root.getChildren()[0] as SettingsView
    v.width = 28
    await t.renderOnce()
    expect(t.captureCharFrame().split("\n")[3]).toContain("⚠ 1 error in settings.json")
  })

  test("the bottom says when only user settings can set a setting", async () => {
    const userOnly = { ...state(), schema: SCHEMA.map((s) => (s.key === "workbench.sideBar.width" ? { ...s, userOnly: true } : s)) }
    const { t, m } = await view(userOnly)
    m.field = "list"
    select(m, "Side Bar Width")
    await t.renderOnce()
    expect(t.captureCharFrame().split("\n").slice(16).join(" ")).toContain("Only user settings")
  })

  test("a long text value is cut to half the row and keeps the title", async () => {
    const long = { ...state(), schema: [{ ...SCHEMA[0]!, kind: { type: "string" as const }, default: "/a/very/long/path/to/the/program" }] }
    long.effective = { "editor.tabSize": "/a/very/long/path/to/the/program" }
    const { t } = await view(long)
    const row = t.captureCharFrame().split("\n")[4]!
    expect(row).toMatch(/^ {2}Tab Size\s+\/a\/very\/long\/…\s*$/)
  })

  test("clicks pick the scope, the search field, a row and a value", async () => {
    const { t, calls } = await view(state())
    const rows = t.captureCharFrame().split("\n")
    await t.mockMouse.click(rows[2]!.indexOf("Workspace"), 2)
    await t.mockMouse.click(rows[2]!.indexOf("User"), 2)
    await t.mockMouse.click(5, 1)
    await t.mockMouse.click(4, 5)
    await t.mockMouse.click(rows[4]!.lastIndexOf("4"), 4)
    expect(calls).toEqual(["scope workspace", "scope user", "focus query", "row 2", "value 1"])
  })
})

describe("object settings", () => {
  const servers: SettingSchema = {
    key: "vstui.languageServers",
    title: "Language Servers",
    group: "Languages",
    description: "Programs that give language features.",
    kind: { type: "object" },
    default: {},
    userOnly: true,
  }

  test("JSON objects are editable inline, rejecting invalid input without leaving the field", () => {
    expect(formatValue(servers, { rust: { command: ["ra"] } })).toContain("JSON")
    const m = model({ ...state(), schema: [servers], effective: { [servers.key]: {} } })
    select(m, "Language Servers")
    expect(m.activate()).toBeNull()
    expect(m.field).toBe("edit")
    m.paste("[]")
    expect(m.key(key("return"))?.kind).toBe("invalid")
    expect(m.field).toBe("edit")
    m.edit.selectFrom(0)
    m.paste('{"rust":{"command":["ra"]}}')
    expect(m.key(key("return"))).toEqual({
      kind: "set", scope: "user", key: "vstui.languageServers", value: { rust: { command: ["ra"] } },
    })
  })
})

describe("settings that extensions add", () => {
  const schema = (kind: SettingSchema["kind"]): SettingSchema => ({
    key: "ext.value",
    title: "Value",
    group: "Ext",
    description: "",
    kind,
    default: 0,
    userOnly: false,
  })

  test("an integer without bounds says only that it must be an integer", () => {
    const any = schema({ type: "integer", min: -9007199254740991, max: 9007199254740991 })
    expect(parseValue(any, "-12")).toEqual({ value: -12 })
    expect(parseValue(any, "x")).toEqual({ error: "Value must be an integer." })
    const low = schema({ type: "integer", min: 1, max: 9007199254740991 })
    expect(parseValue(low, "0")).toEqual({ error: "Value must be an integer of at least 1." })
  })

  test("a number takes decimals within its bounds", () => {
    const n = schema({ type: "number", min: 0, max: null })
    expect(parseValue(n, " 1.5 ")).toEqual({ value: 1.5 })
    expect(parseValue(n, "-1")).toEqual({ error: "Value must be a number of at least 0." })
    expect(parseValue(n, "abc")).toEqual({ error: "Value must be a number of at least 0." })
    expect(parseValue(schema({ type: "number", min: null, max: null }), "1e3")).toEqual({ value: 1000 })
  })
})
