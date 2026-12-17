import { describe, expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import type { ExtensionInfo } from "../src/extensions/protocol"
import { ExtensionsModel, ExtensionsView, formatCount } from "../src/extensions-view"
import type { KeyInput } from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function ext(name: string, more: Partial<ExtensionInfo> = {}): ExtensionInfo {
  return {
    id: `pub.${name}`,
    key: `pub.${name}`,
    name,
    displayName: `${name} ext`,
    publisher: "pub",
    version: "1.0.0",
    description: `About ${name}.`,
    path: `/x/pub.${name}-1.0.0`,
    enabled: true,
    active: false,
    source: "vsix",
    activationError: null,
    restricted: false,
    commands: [],
    commandPalette: [],
    keybindings: [],
    settings: [],
    languages: [],
    themes: [],
    snippets: [],
    grammars: [],
    ...more,
  }
}

const gallery = [{ namespace: "ms", name: "python", version: "2.1.0", displayName: "Python", description: "Python support", downloadCount: 1234567 }]

function model(): ExtensionsModel {
  const m = new ExtensionsModel()
  m.setInstalled([ext("alpha"), ext("beta", { enabled: false })])
  m.field = "list"
  return m
}

describe("ExtensionsModel", () => {
  test("an empty query lists the installed extensions", () => {
    const m = model()
    expect(m.rows().map((r) => r.kind === "installed" && r.info.id)).toEqual(["pub.alpha", "pub.beta"])
  })

  test("e and d enable and disable; Delete uninstalls", () => {
    const m = model()
    expect(m.key(key("d"))).toEqual({ kind: "setEnabled", id: "pub.alpha", enabled: false })
    m.key(key("down"))
    expect(m.key(key("e"))).toEqual({ kind: "setEnabled", id: "pub.beta", enabled: true })
    expect(m.key(key("delete"))).toEqual({ kind: "uninstall", id: "pub.beta", name: "beta ext" })
    expect(m.key(key("return"))).toEqual({ kind: "details", info: m.installed[1]! })
  })

  test("typing searches the marketplace; Enter installs a result", () => {
    const m = model()
    m.field = "query"
    expect(m.key(key("p"))).toEqual({ kind: "search", query: "p" })
    m.setResults("p", gallery, null)
    expect(m.rows()).toEqual([{ kind: "result", result: gallery[0]! }])
    m.key(key("down"))
    expect(m.field as string).toBe("list")
    expect(m.key(key("return"))).toEqual({ kind: "install", namespace: "ms", name: "python" })
    m.setResults("old", [], null)
    expect(m.rows()).toEqual([{ kind: "result", result: gallery[0]! }])
  })

  test("Escape closes; a printable key in the list goes to the query", () => {
    const m = model()
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
    expect(m.key(key("x"))).toEqual({ kind: "search", query: "x" })
    expect(m.field).toBe("query")
  })

  test("download counts are short", () => {
    expect([formatCount(12), formatCount(4500), formatCount(1234567)]).toEqual(["12", "4.5K", "1.2M"])
  })
})

describe("ExtensionsView", () => {
  test("draws installed rows, the dimmed disabled one and the footer", async () => {
    const t = await createTestRenderer({ width: 40, height: 16 })
    const m = model()
    m.setInstalled([ext("alpha", { active: true }), ext("beta", { enabled: false })])
    const view = new ExtensionsView(t.renderer, m, { focus: () => {}, row: () => {} })
    view.visible = true
    view.hasFocus = true
    t.renderer.root.add(view)
    await t.renderOnce()
    const frame = t.captureCharFrame()
    expect(frame).toContain("EXTENSIONS")
    expect(frame).toContain("INSTALLED")
    expect(frame).toContain("alpha ext")
    expect(frame).toContain("beta ext")
    expect(frame).toContain("Disabled")
    expect(frame).toContain("About alpha.")
    t.renderer.destroy()
  })
})

test("an extension that waits for trust says Disabled in Restricted Mode", async () => {
  const t = await createTestRenderer({ width: 60, height: 16 })
  const m = new ExtensionsModel()
  m.setInstalled([ext("gamma", { restricted: true })])
  m.field = "list"
  const view = new ExtensionsView(t.renderer, m, { focus: () => {}, row: () => {} })
  view.visible = true
  view.hasFocus = true
  t.renderer.root.add(view)
  await t.renderOnce()
  const frame = t.captureCharFrame()
  expect(frame).toContain("Restricted")
  expect(frame).toContain("Disabled in Restricted")
  t.renderer.destroy()
})
