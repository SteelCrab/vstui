import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { builtinThemes, extensionThemes, findTheme, loadTheme, parseJsonc, themeItems, themeSettingName, tokenStyle, type TokenRule } from "../src/color-theme"
import type { ExtensionInfo } from "../src/extensions/protocol"

function dir(files: Record<string, unknown>): string {
  const d = mkdtempSync(join(tmpdir(), "vstui-themes-"))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(d, name, ".."), { recursive: true })
    writeFileSync(join(d, name), typeof content === "string" ? content : JSON.stringify(content))
  }
  return d
}

const rule = (scope: string | string[], foreground: string, fontStyle?: string): TokenRule => ({ scopes: [scope].flat().flatMap((s) => s.split(",")).map((s) => s.trim()), foreground, fontStyle })

describe("theme files", () => {
  test("JSON with comments and trailing commas", () => {
    expect(parseJsonc('// c\n{ "a": [1, 2,], /* x */ "b": "//not a comment", }')).toEqual({ a: [1, 2], b: "//not a comment" })
  })

  test("include chains: the child wins, the parent's colors and token rules stay", () => {
    const d = dir({
      "base.json": { colors: { "editor.background": "#111111", "sideBar.background": "#222222" }, tokenColors: [{ scope: "comment", settings: { foreground: "#00ff00" } }] },
      "mid.json": '// a comment\n{ "include": "./base.json", "colors": { "sideBar.background": "#333333", }, }',
      "child.json": { include: "./mid.json", colors: { "editor.background": "#444444" }, tokenColors: [{ scope: "comment", settings: { foreground: "#0000ff" } }] },
    })
    const t = loadTheme({ id: "c", label: "C", uiTheme: "vs-dark", path: join(d, "child.json") })
    expect(t.colors.bg).toBe("#444444")
    expect(t.colors.panel).toBe("#333333")
    expect(tokenStyle(["comment"], t.rules).foreground).toBe("#0000ff")
    expect(t.rules.length).toBe(2)
  })

  test("an include loop and a missing include do not hang or throw", () => {
    const d = dir({ "a.json": { include: "./b.json", colors: { "editor.background": "#010101" } }, "b.json": { include: "./a.json" }, "c.json": { include: "./none.json" } })
    expect(loadTheme({ id: "a", label: "A", uiTheme: "vs-dark", path: join(d, "a.json") }).colors.bg).toBe("#010101")
    expect(loadTheme({ id: "c", label: "C", uiTheme: "vs", path: join(d, "c.json") }).colors.bg).toBe("#ffffff")
  })

  test("missing colors fall back to related colors, then to the theme type's defaults", () => {
    const d = dir({ "t.json": { colors: { "editor.background": "#fafafa", foreground: "#101010" } } })
    const light = loadTheme({ id: "t", label: "T", uiTheme: "vs", path: join(d, "t.json") }).colors
    expect(light.tabActiveBg).toBe("#fafafa")
    expect(light.fg).toBe("#101010")
    expect(light.panel).toBe("#f3f3f3")
    expect(light.statusBar).toBe("#007acc")
    const dark = loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors
    expect(dark.panel).toBe("#252526")
    expect(dark.activityBar).toBe("#333333")
  })

  test("colors with alpha are blended over what they are drawn on", () => {
    const d = dir({ "t.json": { colors: { "editor.background": "#000000", "editor.lineHighlightBackground": "#ffffff80", "activityBar.background": "#ff0000", "activityBar.inactiveForeground": "#0000ff00" } } })
    const c = loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors
    expect(c.currentLine).toBe("#808080")
    expect(c.activityBarInactiveFg).toBe("#ff0000")
    expect(c.bg).toBe("#000000")
  })
})

describe("token colors", () => {
  const rules = [
    rule("entity.name", "#111111"),
    rule("entity.name.function", "#222222", "bold"),
    rule("keyword, storage", "#333333"),
    rule(["keyword.control"], "#444444"),
    rule("keyword.control", "#555555"),
    rule("source.rust keyword", "#666666"),
    rule("string", "#777777", "italic underline"),
  ]

  test("the most specific matching rule wins; equal ones go to the later rule", () => {
    expect(tokenStyle(["entity.name.function.rust"], rules)).toEqual({ foreground: "#222222", bold: true, italic: false, underline: false })
    expect(tokenStyle(["entity.name.type"], rules).foreground).toBe("#111111")
    expect(tokenStyle(["keyword.control.flow"], rules).foreground).toBe("#555555")
    expect(tokenStyle(["storage.type"], rules).foreground).toBe("#333333")
    expect(tokenStyle(["string.quoted"], rules)).toMatchObject({ italic: true, underline: true })
  })

  test("a prefix must end at a dot, and selectors with parents need a parent", () => {
    expect(tokenStyle(["keywords"], rules).foreground).toBeUndefined()
    expect(tokenStyle(["keyword"], rules).foreground).toBe("#333333")
  })

  test("later candidate scopes are tried when the first matches nothing", () => {
    expect(tokenStyle(["variable.other.property", "entity.name.x"], rules).foreground).toBe("#111111")
  })

  test("built-in themes color vstui's highlight names like VS Code", () => {
    const dark = loadTheme(findTheme("Dark Modern", [])!)
    expect(dark.syntax("keyword").foreground).toBe("#569cd6")
    expect(dark.syntax("function.method").foreground).toBe("#dcdcaa")
    expect(dark.syntax("string").foreground).toBe("#ce9178")
    expect(dark.syntax("comment").foreground).toBe("#6a9955")
    expect(dark.syntax("type").foreground).toBe("#4ec9b0")
    expect(dark.syntax("number").foreground).toBe("#b5cea8")
    expect(dark.syntax("punctuation.bracket").foreground).toBe("#cccccc")
    const light = loadTheme(findTheme("Light+", [])!)
    expect(light.syntax("keyword").foreground).toBe("#0000ff")
    expect(light.syntax("function").foreground).toBe("#795e26")
  })
})

describe("the theme list", () => {
  test("built-in themes: Dark Modern, Light Modern, Dark+, Light+, High Contrast Dark", () => {
    expect(builtinThemes().map((t) => t.label)).toEqual(["Dark Modern", "Light Modern", "Dark+", "Light+", "Dark High Contrast"])
    for (const info of builtinThemes()) {
      const t = loadTheme(info)
      expect(t.errors, info.label).toEqual([])
    }
    expect(loadTheme(findTheme("Dark Modern", [])!).colors.bg).toBe("#1f1f1f")
    expect(loadTheme(findTheme("Light Modern", [])!).colors.bg).toBe("#ffffff")
    expect(loadTheme(findTheme("Dark+", [])!).colors.statusBar).toBe("#007acc")
    expect(loadTheme(findTheme("Dark High Contrast", [])!).type).toBe("hc")
  })

  test("VS Code's setting values find the same themes", () => {
    expect(findTheme("Default Dark Modern", [])?.label).toBe("Dark Modern")
    expect(findTheme("Default Light+", [])?.label).toBe("Light+")
    expect(findTheme("Default High Contrast", [])?.label).toBe("Dark High Contrast")
    expect(findTheme("Nope", [])).toBeUndefined()
  })

  test("themes of enabled extensions, by uiTheme", () => {
    const d = dir({ "themes/ocean.json": { colors: { "editor.background": "#003344" } } })
    const ext = { id: "me.ocean", displayName: "Ocean", path: d, enabled: true, themes: [{ label: "Ocean", uiTheme: "vs-dark", path: "./themes/ocean.json" }, { bad: 1 }] }
    const off = { ...ext, id: "me.off", enabled: false, themes: [{ label: "Off", uiTheme: "vs", path: "./x.json" }] }
    const list = extensionThemes([ext, off] as unknown as ExtensionInfo[])
    expect(list).toEqual([{ id: "Ocean", label: "Ocean", uiTheme: "vs-dark", path: join(d, "themes/ocean.json"), extension: "Ocean" }])
    const t = loadTheme(findTheme("Ocean", list)!)
    expect(t.colors.bg).toBe("#003344")
    expect(t.type).toBe("dark")
  })

  test("the setting names a built-in theme by label, an extension's by its id", () => {
    expect(themeSettingName(builtinThemes()[1]!)).toBe("Light Modern")
    expect(themeSettingName({ id: "ocean-id", label: "Ocean", uiTheme: "vs", path: "/x", extension: "Ocean" })).toBe("ocean-id")
    const items = themeItems([builtinThemes()[0]!, builtinThemes()[1]!, { id: "o", label: "Ocean", uiTheme: "vs", path: "/x", extension: "Ocean Pack" }])
    expect(items.map((i) => [i.id, i.label, i.detail])).toEqual([
      ["Dark Modern", "Dark Modern", "dark themes"],
      ["Light Modern", "Light Modern", "light themes"],
      ["o", "Ocean", "Ocean Pack"],
    ])
  })

  test("an extension theme outside its folder is refused", () => {
    const d = dir({})
    const ext = { id: "me.x", displayName: "X", path: d, enabled: true, themes: [{ label: "Escape", uiTheme: "vs", path: "../../etc/theme.json" }] }
    expect(extensionThemes([ext] as unknown as ExtensionInfo[])).toEqual([])
  })
})
