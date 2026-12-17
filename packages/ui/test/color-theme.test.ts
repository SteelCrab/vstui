import { describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { builtinThemes, extensionThemes, fallbackTheme, findTheme, loadTheme, themeItems, themeSettingName, themeSettingValue, tokenStyle, type TokenRule } from "../src/color-theme"
import { parseJsonc } from "../src/jsonc"
import type { ExtensionInfo } from "../src/extensions/protocol"
import { tempDir } from "./temp"

function dir(files: Record<string, unknown>): string {
  const d = tempDir("vstui-themes-")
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

  test("commas and comment marks inside strings stay", () => {
    expect(parseJsonc('{"a": "x,}", "b": ["y,]", ], "c": "/* no */ // no",}')).toEqual({ a: "x,}", b: ["y,]"], c: "/* no */ // no" })
    expect(parseJsonc('{"a": "q\\",}", }')).toEqual({ a: 'q",}' })
  })

  test("the line highlight border is not a fill for the current line", () => {
    const d = dir({ "t.json": { colors: { "editor.background": "#000000", "editor.lineHighlightBorder": "#ff0000" } } })
    expect(loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors.currentLine).toBe("#282828")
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

  test("a rule without a scope: the child's wins over the parent's", () => {
    const d = dir({
      "base.json": { tokenColors: [{ settings: { foreground: "#111111" } }] },
      "child.json": { include: "./base.json", tokenColors: [{ settings: { foreground: "#222222" } }] },
    })
    expect(loadTheme({ id: "c", label: "C", uiTheme: "vs-dark", path: join(d, "child.json") }).colors.fg).toBe("#222222")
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

  test("the Markdown preview's text colors come from VS Code's ids, with VS Code's defaults", () => {
    const modern = (label: string) => loadTheme(builtinThemes().find((t) => t.label === label)!).colors
    const dark = modern("Dark Modern")
    expect([dark.textLink, dark.textLinkActive, dark.textBlockQuoteBg, dark.textBlockQuoteBorder]).toEqual(["#4daafc", "#4daafc", "#2b2b2b", "#616161"])
    expect([dark.textCodeBlockBg, dark.textPreformatFg, dark.textPreformatBg, dark.textSeparator]).toEqual(["#2b2b2b", "#d0d0d0", "#3c3c3c", "#21262d"])
    const light = modern("Light Modern")
    expect([light.textLink, light.textBlockQuoteBg, light.textCodeBlockBg, light.textPreformatFg]).toEqual(["#005fb8", "#f8f8f8", "#f8f8f8", "#3b3b3b"])
    // #0000001F over white.
    expect(light.textPreformatBg).toBe("#e0e0e0")
    const d = dir({ "t.json": { colors: { "editor.background": "#000000" } } })
    const plain = loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors
    expect([plain.textLink, plain.textPreformatFg, plain.textBlockQuoteBorder]).toEqual(["#3794ff", "#d7ba7d", "#003d66"])
  })

  test("colors with alpha are blended over what they are drawn on", () => {
    const d = dir({ "t.json": { colors: { "editor.background": "#000000", "editor.lineHighlightBackground": "#ffffff80", "activityBar.background": "#ff0000", "activityBar.inactiveForeground": "#0000ff00" } } })
    const c = loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors
    expect(c.currentLine).toBe("#808080")
    expect(c.activityBarInactiveFg).toBe("#ff0000")
    expect(c.bg).toBe("#000000")
  })
})

describe("the panel, problems, widgets and the terminal", () => {
  const builtin = (label: string) => loadTheme(builtinThemes().find((t) => t.label === label)!).colors
  const light = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16) > 3 * 0xc0

  test("Light Modern makes the panel and the terminal light", () => {
    const c = builtin("Light Modern")
    expect([c.panelBg, c.terminalBg, c.terminalFg, c.panelTitleActive, c.panelBorder, c.terminalCursor]).toEqual(["#f8f8f8", "#f8f8f8", "#3b3b3b", "#3b3b3b", "#e5e5e5", "#005fb8"])
    expect([c.ansiBlue, c.ansiGreen, c.ansiWhite, c.ansiBrightWhite]).toEqual(["#0451a5", "#107c10", "#555555", "#a5a5a5"])
    expect([c.editorError, c.editorWarning, c.editorInfo]).toEqual(["#e51400", "#bf8803", "#1a85ff"])
    for (const field of ["hoverBg", "suggestBg", "errorBg", "warningBg", "infoBg"] as const) expect(light(c[field]), field).toBe(true)
  })

  test("Run and Debug takes VS Code's debug colors: Light Modern stays light", () => {
    const c = builtin("Light Modern")
    expect([c.statusBarDebugging, c.statusBarDebuggingFg]).toEqual(["#fd716c", "#000000"])
    expect([c.breakpoint, c.breakpointDisabled, c.stackFrame, c.debugStop, c.debugContinue, c.debugRestart]).toEqual([
      "#e51400",
      "#848484",
      "#be8700",
      "#a1260d",
      "#007acc",
      "#388a34",
    ])
    for (const field of ["stackFrameBg", "focusedFrameBg", "debugToolBar"] as const) expect(light(c[field]), field).toBe(true)
    expect([c.debugConsoleError, c.debugConsoleWarning, c.debugConsoleInfo]).toEqual([c.error, c.editorWarning, c.editorInfo])
    const dark = builtin("Dark Modern")
    expect([dark.statusBarDebugging, dark.debugToolBar, dark.stackFrame]).toEqual(["#0078d4", "#181818", "#ffcc00"])
    expect(light(dark.stackFrameBg)).toBe(false)
    expect(builtin("Dark+").statusBarDebugging).toBe("#cc6633")
  })

  test("Dark Modern keeps VS Code's dark colors", () => {
    const c = builtin("Dark Modern")
    expect([c.panelBg, c.terminalBg, c.terminalFg, c.panelTitleActive, c.panelBorder]).toEqual(["#181818", "#181818", "#cccccc", "#cccccc", "#2b2b2b"])
    expect([c.ansiBlack, c.ansiRed, c.ansiBrightRed, c.ansiBrightWhite]).toEqual(["#000000", "#cd3131", "#f14c4c", "#e5e5e5"])
    expect([c.editorError, c.editorWarning, c.editorInfo, c.terminalCursor]).toEqual(["#f14c4c", "#cca700", "#3794ff", "#cccccc"])
    expect(light(c.errorBg)).toBe(false)
  })

  test("a theme's own colors: panel, hover, suggest, terminal and its 16 colors", () => {
    const d = dir({
      "t.json": {
        colors: {
          "panel.background": "#101010",
          "editorHoverWidget.background": "#202020",
          "editorHoverWidget.border": "#303030",
          "editorSuggestWidget.background": "#404040",
          "editorSuggestWidget.selectedBackground": "#505050",
          "terminal.background": "#000080",
          "terminal.ansiRed": "#ff0000",
          "terminal.ansiBrightCyan": "#00ffff",
          "editorWarning.foreground": "#ffaa00",
        },
      },
    })
    const c = loadTheme({ id: "t", label: "T", uiTheme: "vs-dark", path: join(d, "t.json") }).colors
    expect([c.panelBg, c.hoverBg, c.hoverBorder, c.suggestBg, c.suggestSelectedBg, c.terminalBg]).toEqual(["#101010", "#202020", "#303030", "#404040", "#505050", "#000080"])
    expect([c.ansiRed, c.ansiBrightCyan, c.ansiGreen, c.editorWarning]).toEqual(["#ff0000", "#00ffff", "#0dbc79", "#ffaa00"])
  })

  test("High Contrast uses VS Code's high contrast terminal colors", () => {
    const c = builtin("Dark High Contrast")
    expect([c.ansiBlue, c.ansiBrightBlue, c.terminalFg]).toEqual(["#0000ee", "#5c5cff", "#ffffff"])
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
    expect(builtinThemes().map((t) => t.label)).toEqual(["Dark Modern", "Light Modern", "Dark+", "Light+", "Dark (Visual Studio)", "Light (Visual Studio)", "Dark High Contrast"])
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
    expect(list).toEqual([{ id: "Ocean", label: "Ocean", uiTheme: "vs-dark", path: join(d, "themes/ocean.json"), extension: "Ocean", root: d }])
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

  test("an extension theme's include and token colors file must be in its folder", () => {
    const d = dir({
      "outside.json": { colors: { "editor.background": "#ff0000" }, tokenColors: [{ scope: "comment", settings: { foreground: "#ff0000" } }] },
      "ext/themes/a.json": { include: "../../outside.json", colors: { "sideBar.background": "#123456" } },
      "ext/themes/b.json": { tokenColors: "../../outside.json" },
      "ext/themes/c.json": { include: "./a.json", tokenColors: "./tokens.json" },
      "ext/themes/tokens.json": { tokenColors: [{ scope: "comment", settings: { foreground: "#00ff00" } }] },
    })
    const root = join(d, "ext")
    const a = loadTheme({ id: "a", label: "A", uiTheme: "vs-dark", path: join(root, "themes/a.json"), extension: "X", root })
    expect(a.colors.bg).toBe("#1e1e1e")
    expect(a.colors.panel).toBe("#123456")
    expect(a.errors).toEqual([`"../../outside.json" is outside the extension's folder`])
    const b = loadTheme({ id: "b", label: "B", uiTheme: "vs-dark", path: join(root, "themes/b.json"), extension: "X", root })
    expect(b.rules).toEqual([])
    expect(b.errors.length).toBe(1)
    const c = loadTheme({ id: "c", label: "C", uiTheme: "vs-dark", path: join(root, "themes/c.json"), extension: "X", root })
    expect(c.colors.panel).toBe("#123456")
    expect(tokenStyle(["comment"], c.rules).foreground).toBe("#00ff00")
  })

  test("VS Code's own settings file gets VS Code's theme ids", () => {
    const light = builtinThemes()[1]!
    expect(themeSettingValue(light, false)).toBe("Light Modern")
    expect(themeSettingValue(light, true)).toBe("Default Light Modern")
    expect(builtinThemes().map((t) => themeSettingValue(t, true))).toEqual(["Default Dark Modern", "Default Light Modern", "Default Dark+", "Default Light+", "Visual Studio Dark", "Visual Studio Light", "Default High Contrast"])
    const ext = { id: "ocean-id", label: "Ocean", uiTheme: "vs", path: "/x", extension: "Ocean" }
    expect(themeSettingValue(ext, true)).toBe("ocean-id")
  })

  test("an extension theme outside its folder is refused", () => {
    const d = dir({})
    const ext = { id: "me.x", displayName: "X", path: d, enabled: true, themes: [{ label: "Escape", uiTheme: "vs", path: "../../etc/theme.json" }] }
    expect(extensionThemes([ext] as unknown as ExtensionInfo[])).toEqual([])
  })
})

describe("Visual Studio themes and unknown names", () => {
  test("Dark (Visual Studio) and Light (Visual Studio), with VS Code's ids", () => {
    const dark = findTheme("Visual Studio Dark", [])!
    expect(dark.label).toBe("Dark (Visual Studio)")
    expect(findTheme("Dark (Visual Studio)", [])).toBe(dark)
    expect(loadTheme(dark).colors.bg.toLowerCase()).toBe("#1e1e1e")
    const light = findTheme("Visual Studio Light", [])!
    expect(light.label).toBe("Light (Visual Studio)")
    expect(loadTheme(light).type).toBe("light")
  })

  test("an unknown name falls back by its family", () => {
    expect(fallbackTheme("Solarized Light").label).toBe("Light Modern")
    expect(fallbackTheme("Default High Contrast Light").label).toBe("Light Modern")
    expect(fallbackTheme("Some High Contrast").label).toBe("Dark High Contrast")
    expect(fallbackTheme("Monokai").label).toBe("Dark Modern")
  })
})
