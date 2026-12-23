import { expect, test } from "bun:test"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { builtinThemes, findTheme, loadTheme, themeTemplate, userTheme, userThemes, WORKSPACE_COLORS, workspaceThemes } from "../src/color-theme"
import { themePresets, themeVariants } from "../src/theme-presets"
import { defaults, type IconStyle } from "../src/workspace-layout"
import { tempDir } from "./temp"

function fixture() {
  const dir = tempDir("vstui-user-themes-")
  const settings = join(dir, "settings.json")
  const folder = join(dir, "themes")
  const write = (name: string, data: unknown) => {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, name), typeof data === "string" ? data : JSON.stringify(data))
  }
  return { settings, folder, write }
}

test("chat offers the Modern pair first and local JSON themes in filename order", () => {
  const { settings, write } = fixture()
  expect(userThemes(settings)).toEqual({ themes: [], errors: [] })
  expect(userThemes("")).toEqual({ themes: [], errors: [] })
  write("z.json", { name: "Bright", type: "light" })
  write("a.json", '// local\n{ "name": "  Night  ", "type": "dark", }')
  write("other.jsonc", "{")
  const found = userThemes(settings)
  expect(found.errors).toEqual([])
  const picker = workspaceThemes(found.themes)
  expect(picker.map((theme) => theme.id)).toEqual(["Default Dark Modern", "Default Light Modern", "Night", "Bright"])
  expect(loadTheme(picker[2]!).colors).toEqual(loadTheme(picker[0]!).colors)
  expect(loadTheme(picker[3]!).rules).toEqual(loadTheme(picker[1]!).rules)
  expect(findTheme("Default Dark+", [])).toBeDefined()
})

test("theme discovery isolates invalid files, duplicate and reserved names", () => {
  const { settings, write } = fixture()
  write("a.json", { name: "Sunrise", type: "light" })
  write("broken.json", "{")
  write("duplicate.json", { name: "Sunrise", type: "dark" })
  write("invalid.json", { name: "Sunset", type: "red" })
  write("name.json", { name: "Hidden\u001b[2m", type: "dark" })
  write("reserved.json", { name: "Default Light Modern", type: "dark" })
  write("label.json", { name: "Dark Modern", type: "dark" })
  write("b.json", { name: "Dusk", type: "dark" })
  const { errors, themes } = userThemes(settings)
  expect(themes.map((info) => info.label)).toEqual(["Sunrise", "Dusk"])
  expect(errors.map((text) => text.split(":")[0])).toEqual([
    "broken.json", "duplicate.json", "invalid.json", "label.json", "name.json", "reserved.json",
  ])
})

test("local themes ignore includes, external token files and symbolic links", () => {
  const { settings, write, folder } = fixture()
  const other = fixture()
  other.write("other.json", { name: "Outside", type: "dark", colors: { "editor.background": "#0f0" } })
  const external = join(other.folder, "other.json")
  write("self.json", { name: "Self", type: "dark", include: external, tokenColors: external })
  symlinkSync(external, join(folder, "link.json"))
  const { themes, errors } = userThemes(settings)
  expect(themes).toHaveLength(1)
  expect(errors[0]).toContain("include")
  expect(errors[1]).toContain("tokenColors")
  const theme = loadTheme(themes[0]!)
  const base = loadTheme(builtinThemes()[0]!)
  expect(theme.colors).toEqual(base.colors)
  expect(theme.rules).toEqual(base.rules)

  const linked = fixture()
  symlinkSync(folder, linked.folder)
  expect(userThemes(linked.settings).themes).toEqual([])
})

test("a validated snapshot combines token, appearance and icon overrides with inherited colors", () => {
  const { settings, write } = fixture()
  const mask = Array(16).fill(".......##.......")
  write("custom.json", {
    name: "Local", type: "light",
    colors: {
      "editor.background": "#fff", "vstui.sidebar.background": "#101010",
      "vstui.sidebar.icon": "#ffffff80", "vstui.chat.agent": "#abc", "vstui.accent": "#1234",
      "vstui.sidebar.unknown": "#ccc", "vstui.chat.error": "green", "editor.foreground": 1,
    },
    tokenColors: [
      { scope: "comment", settings: { foreground: "#012345", fontStyle: "italic" } },
      { scope: "comment", settings: { foreground: "wrong" } },
      { scope: 8, settings: { foreground: "#123" } },
    ],
    appearance: { iconSize: 4, chatWidth: 30, iconStyles: { git: "puppy" }, showAgentName: false },
    icons: { chat: mask, git: "/tmp/icon.svg" },
  })
  const { errors, themes } = userThemes(settings)
  for (const key of ["sidebar.unknown", "chat.error", "editor.foreground", "tokenColors[1]", "tokenColors[2]", "appearance.chatWidth", "icons.git"]) {
    expect(errors.some((error) => error.includes(key))).toBe(true)
  }
  write("custom.json", "{")
  const theme = loadTheme(themes[0]!)
  expect(theme.type).toBe("light")
  expect(theme.colors.bg).toBe("#ffffff")
  expect(theme.colors.fg).toBe(loadTheme(builtinThemes()[1]!).colors.fg)
  expect(theme.workspace).toEqual({
    "sidebar.background": "#101010", "sidebar.icon": "#888888", "chat.agent": "#aabbcc", accent: "#c0c4c9",
  })
  expect(theme.syntax("comment")).toMatchObject({ foreground: "#012345", italic: true })
  expect(theme.appearance).toEqual({ iconSize: 4, iconStyles: { git: "puppy" }, showAgentName: false })
  expect(theme.icons).toEqual({ chat: mask })
  expect(theme.errors).toHaveLength(errors.length)
  expect(userThemes(settings).themes).toEqual([])
})

test("all documented workspace color keys can be overridden separately", () => {
  const { settings, write } = fixture()
  const colors = Object.fromEntries(WORKSPACE_COLORS.map((key, i) => ["vstui." + key, "#" + i.toString(16).padStart(6, "0")]))
  write("palette.json", { name: "Palette", type: "dark", colors })
  const { errors, themes } = userThemes(settings)
  expect(errors).toEqual([])
  const theme = loadTheme(themes[0]!)
  for (const key of WORKSPACE_COLORS) expect(theme.workspace[key]).toBe(colors["vstui." + key])
})

test("editable theme examples provide working dark and light colors for every control", () => {
  const { themes, errors } = userThemes(join(import.meta.dir, "../../../docs/settings.json"))
  expect(errors).toEqual([])
  expect(themes.map((theme) => theme.label)).toEqual(expect.arrayContaining(["Daylight", "Midnight", "Orange Cat Light"]))
  for (const info of themes) {
    const theme = loadTheme(info)
    expect(theme.errors).toEqual([])
    expect(theme.workspace.glass).toBeUndefined()
    expect(Object.keys(theme.workspace).sort()).toEqual(WORKSPACE_COLORS.filter(key => key !== "glass").sort())
  }
})

test("Orange Cat Light uses the cat for replies and coordinates the dock and composer", () => {
  const { themes } = userThemes(join(import.meta.dir, "../../../docs/settings.json"))
  const example = themes.find(theme => theme.label === "Orange Cat Light")
  if (!example) throw new Error("Missing Orange Cat Light theme")
  const theme = loadTheme(example)
  expect(theme.type).toBe("light")
  expect(theme.appearance).toMatchObject({ iconStyle: "cat", toolbar: "dock", showMascot: true })
  expect(theme.workspace).toMatchObject({
    "chat.background": "#fffaf2", "chat.mark": "#ef710b",
    "sidebar.activeIcon": "#de6000", "composer.send": "#d35400",
  })
  for (const [ink, bg] of [
    ["chat.foreground", "chat.background"], ["chat.agent", "chat.background"],
    ["chat.userForeground", "chat.userBackground"], ["composer.placeholder", "composer.background"],
    ["sidebar.icon", "sidebar.background"], ["git.buttonForeground", "git.buttonBackground"],
  ] as const) {
    expect(contrast(theme.workspace[ink]!, theme.workspace[bg]!)).toBeGreaterThanOrEqual(4.5)
  }
})

test("copying a theme keeps only validated inline colors, icons, styles and token rules", () => {
  const mask = Array(16).fill("...#............")
  const source = userTheme("", {
    name: "Personal", type: "dark", include: "/ignored",
    colors: { "vstui.accent": "#bad", "vstui.invalid": "#fff" },
    appearance: { iconStyles: { chat: "folded" }, chatWidth: 1 },
    icons: { menu: mask },
    tokenColors: [{ scope: "comment", settings: { foreground: "#012345", fontStyle: "bold" } }],
  })
  const template = themeTemplate(source)
  template.icons.chat = mask
  expect(source.definition.icons.chat).toBeUndefined()
  const copy = loadTheme(userTheme("", JSON.parse(JSON.stringify(template))))
  expect(copy.errors).toEqual([])
  expect(copy.icons).toEqual({ chat: mask, menu: mask })
  expect(copy.workspace).toEqual({ accent: "#bbaadd" })
  expect(copy.appearance).toEqual({ iconStyles: { chat: "folded" } })
  expect(copy.syntax("comment")).toMatchObject({ foreground: "#012345", bold: true })
})

function luminance(color: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, coefficient, index) => {
    const channel = parseInt(color.slice(1 + index * 2, 3 + index * 2), 16) / 255
    const value = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    return sum + coefficient * value
  }, 0)
}

function contrast(ink: string, background: string): number {
  const a = luminance(ink)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

test("Gray and Black keep text, borders and controls readable in light and dark modes", () => {
  for (const type of ["light", "dark"] as const) {
    const preset = themePresets(type)[0]!
    const variants = themeVariants(themeTemplate(userTheme("", preset)), "cat")
    for (const name of ["Gray", "Black"]) {
      const variant = variants.find(v => v.name.endsWith(" · " + name))!
      const theme = loadTheme(userTheme("", variant))
      const p = theme.workspace
      if (name === "Black") {
        if (type === "light") expect(p.accent).toBe("#000000")
        else expect([theme.colors.bg, p["chat.background"], p["header.background"]]).toEqual(["#000000", "#000000", "#000000"])
      }
      for (const [ink, bg] of [
        ["chat.foreground", "chat.background"], ["chat.userForeground", "chat.userBackground"],
        ["composer.placeholder", "composer.background"], ["composer.provider", "composer.background"],
        ["composer.send", "composer.background"], ["sidebar.icon", "sidebar.background"],
        ["sidebar.activeIcon", "sidebar.hoverBackground"], ["git.buttonForeground", "git.buttonBackground"],
        ["border", "chat.background"], ["border", "sidebar.background"],
      ] as const) {
        expect(contrast(p[ink]!, p[bg]!)).toBeGreaterThanOrEqual(ink === "border" ? 3 : 4.5)
      }
    }
  }
})

test("each preset has its own layout and readable text in both light and dark modes", () => {
  const styles: IconStyle[] = ["cat", "folded", "puppy", "line", "duo", "solid", "penguin", "crab", "monkey"]
  const layouts = new Set<string>()
  const backgrounds = new Set<string>()
  for (const type of ["light", "dark"] as const) {
    const presets = themePresets(type)
    expect(presets.map((p) => p.appearance.iconStyle)).toEqual([...styles, "line", "line", "snowman"])
    expect(presets.slice(6).map(p => p.name)).toEqual(["Penguin", "Crab", "Monkey", "Liquid Glass", "Game", "Christmas"].map(name =>
      name + (type === "light" ? " Light" : " Dark")))
    for (const preset of presets) {
      const theme = loadTheme(userTheme("", JSON.parse(JSON.stringify(preset))))
      expect(theme.errors).toEqual([])
      expect(theme.type).toBe(type)
      const { iconStyle, ...layout } = theme.appearance
      expect(iconStyle).toBe(preset.appearance.iconStyle)
      expect(layout.iconSize ?? defaults.iconSize).toBe(2)
      layouts.add(JSON.stringify(layout))
      backgrounds.add(theme.colors.bg)
      for (const [ink, surface] of [
        ["chat.foreground", "chat.background"], ["chat.userForeground", "chat.userBackground"],
        ["chat.agent", "chat.background"], ["chat.tool", "chat.background"],
        ["header.usage", "header.background"], ["composer.placeholder", "composer.background"],
        ["composer.provider", "composer.background"], ["git.branch", "git.background"],
        ["sidebar.icon", "sidebar.background"], ["git.buttonForeground", "git.buttonBackground"],
      ] as const) {
        expect(contrast(theme.workspace[ink]!, theme.workspace[surface]!)).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
  expect(layouts.size).toBe(themePresets("light").length)
  expect(backgrounds.size).toBe(layouts.size * 2)
})
