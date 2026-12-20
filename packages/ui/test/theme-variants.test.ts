import { expect, test } from "bun:test"
import { builtinThemes, loadTheme, themeTemplate, userTheme } from "../src/color-theme"
import { themePresets, themeVariants } from "../src/theme-presets"
import { activeSwatch, themeSwatch } from "../src/theme-swatch"

for (const type of ["light", "dark"] as const) {
  test(type + " palettes keep the preset's artwork, material and layout while coordinating workspace colors", () => {
    for (const preset of themePresets(type)) {
      const source = themeTemplate(userTheme("", preset))
      const variants = themeVariants(source, "line")
      const swatches = variants.map(themeSwatch)
      expect(variants).toHaveLength(11)
      expect(variants.slice(-2).map(v => v.name)).toEqual([preset.name + " · Gray", preset.name + " · Black"])
      expect(new Set(variants.map(v => v.name)).size).toBe(variants.length)
      for (const key of ["vstui.accent", "vstui.chat.background", "vstui.chat.userBackground", "vstui.composer.background", "vstui.sidebar.background"] as const) {
        expect(new Set(variants.map(v => v.colors[key])).size).toBe(variants.length)
      }
      for (const variant of variants) {
        expect(variant.type).toBe(type)
        expect(variant.appearance).toEqual(preset.appearance)
        expect(variant.colors["vstui.glass"]).toBe(preset.colors["vstui.glass"])
        expect(userTheme("", variant).definition.errors).toEqual([])
      }
      for (const variant of variants.slice(-2)) {
        const swatch = themeSwatch(variant)
        expect(new Set(swatch.colors).size).toBe(4)
        for (const color of [...swatch.colors, swatch.border]) expect(color).toMatch(/^#(..)\1\1$/)
      }
      const active = loadTheme(userTheme("", variants[0]!))
      expect(activeSwatch(active, preset.appearance.iconStyle, active.workspace.accent!)).toEqual(swatches[0]!)
      expect(source).toEqual(themeTemplate(userTheme("", preset)))
    }
  })
}

test("recoloring a custom theme preserves fonts, icons and syntax and replaces a prior color suffix", () => {
  const mark = Array(16).fill("...#######......")
  const custom = userTheme("", {
    name: "Studio", type: "dark", colors: { "editorCursor.foreground": "#ffeedd" },
    icons: { mark },
    appearance: { iconStyle: "puppy", toolbar: "dock", fontScale: 115, accent: "#ff0000", iconStyles: { git: "cat" } },
    tokenColors: [{ scope: "keyword", settings: { foreground: "#112233" } }],
  })
  expect(custom.definition.errors).toEqual([])
  const first = themeVariants(themeTemplate(custom), "line")[0]!
  const next = themeVariants(themeTemplate(userTheme("", first)), "line")[1]!
  expect(first.name).toBe("Studio · Apricot")
  expect(next.name).toBe("Studio · Lilac")
  const installed = userTheme("", next).definition
  expect(installed.errors).toEqual([])
  expect(installed.colors["editorCursor.foreground"]).toBe("#ffeedd")
  expect(installed.appearance).toEqual({ ...custom.definition.appearance, accent: installed.colors["vstui.accent"] })
  expect(installed.icons).toEqual({ mark })
  expect(installed.rules).toEqual(custom.definition.rules)
  expect(custom.definition.appearance.accent).toBe("#ff0000")
})

test("a built-in theme uses the current icon style and its own brightness", () => {
  for (const info of builtinThemes().slice(0, 2)) {
    const variant = themeVariants(themeTemplate(info), "folded")[0]!
    expect(variant.appearance.iconStyle).toBe("folded")
    expect(loadTheme(info).type).toBe(variant.type)
  }
})
