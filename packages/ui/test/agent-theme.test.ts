import { expect, test } from "bun:test"
import { MAX_THEME_RESPONSE, themePrompt, themeResponse, type GeneratedTheme } from "../src/agent-theme"
import { loadTheme, themeTemplate, userTheme } from "../src/color-theme"
import { themePresets } from "../src/theme-presets"

const source = {
  name: "보라빛 정원",
  type: "light",
  colors: { "vstui.accent": "#713fa4", "vstui.chat.background": "#fbf8ff", "vstui.composer.background": "#efeaf8" },
  appearance: {
    fontFamily: "Apple SD Gothic Neo", fontScale: 110, iconStyle: "folded", iconStyles: { git: "line" },
    sidebarWidth: 8, toolbar: "center", chatWidth: 80, composerPadding: 2,
  },
  icons: { mark: Array(16).fill("....########....") },
} satisfies GeneratedTheme
const json = JSON.stringify(source)

test("the generation prompt quotes the brief as data and describes the supported UI controls", () => {
  const request = '보라색 "고양이"\n큰 글꼴'
  const prompt = themePrompt(request, "dark")
  expect(prompt).toContain(JSON.stringify(request))
  expect(prompt).toContain('defaulting to "dark"')
  expect(prompt).toContain("Do not use tools")
  for (const key of ["vstui.accent", "vstui.chat.background", "fontFamily", "fontScale", "iconStyle", "folded", "chatWidth"]) {
    expect(prompt).toContain(key)
  }
})

test("one complete local theme round trips through the real theme loader and template writer", () => {
  for (const response of [json, "```json\n" + json + "\n```", "```\r\n" + json + "\r\n```"]) {
    const result = themeResponse(response)
    expect(result).toEqual(source)
    const info = userTheme("", result)
    expect(themeTemplate(info)).toEqual(result)
    const theme = loadTheme(info)
    expect(theme.errors).toEqual([])
    expect(theme.workspace.accent).toBe(source.colors["vstui.accent"])
    expect(theme.appearance).toMatchObject(source.appearance)
    expect(theme.icons).toEqual(source.icons)
  }
})

test("all local presets and appearance-only changes use the same validated format", () => {
  for (const type of ["dark", "light"] as const) {
    for (const preset of themePresets(type)) {
      expect(themeResponse(JSON.stringify(preset))).toEqual({ ...preset, icons: {} })
    }
  }
  const font = { name: "Large Text", type: "dark", appearance: { fontScale: 120 } } as const
  expect(themeResponse(JSON.stringify(font))).toEqual({ ...font, colors: {}, icons: {} })
})

test("one bad field rejects the whole preview including paths, unsupported options and invalid artwork", () => {
  for (const patch of [
    { name: "../other" }, { name: "C:\\theme" }, { name: "." }, { name: "a".repeat(65) }, { name: "Default Dark Modern" },
    { type: "auto" }, { include: "other.json" }, { tokenColors: "other.json" }, { path: "/tmp/theme.json" },
    { command: "anything" }, { colors: { ...source.colors, "vstui.unknown": "#fff" } },
    { colors: { "some.custom.key": "#123" } }, { colors: { "editor.foreground": "url(file:///tmp/x)" } },
    { appearance: { fontFamily: "../font.ttf" } }, { appearance: { fontScale: 121 } }, { appearance: { chatWidth: 39 } },
    { appearance: { iconStyles: { git: "other" } } }, { appearance: { ...source.appearance, settings: {} } },
    { icons: { mark: "https://example.com/image" } }, { icons: { mark: Array(16).fill("################") } },
  ]) {
    expect(() => themeResponse(JSON.stringify({ ...source, ...patch }))).toThrow("The agent returned an invalid theme.")
  }
})

test("oversize, empty or ambiguous replies never reach the preview", () => {
  expect(themeResponse(json.padEnd(MAX_THEME_RESPONSE))).toEqual(source)
  for (const input of [
    "", "[]", "null", "{}", '{"name":"No changes","type":"dark"}', json.padEnd(MAX_THEME_RESPONSE + 1),
    json + json, "```sh\n" + json + "\n```", "```json\n" + json + "\n```\n```json\n" + json + "\n```",
    '{"__proto__":{"include":"other.json"},' + json.slice(1),
  ]) expect(() => themeResponse(input)).toThrow("The agent returned an invalid theme.")
})
