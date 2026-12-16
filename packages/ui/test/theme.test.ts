import { afterEach, expect, test } from "bun:test"
import { builtinThemes, loadTheme } from "../src/color-theme"
import { applyTheme, color, styleAttributes, styleColor, theme } from "../src/theme"

const named = (label: string) => loadTheme(builtinThemes().find((t) => t.label === label)!)

afterEach(() => applyTheme(named("Dark Modern")))

test("Dark Modern applies at start", () => {
  expect(theme.bg).toBe("#1f1f1f")
  expect(styleColor("keyword")).toEqual(color("#569cd6"))
})

test("another theme changes every color at once", () => {
  applyTheme(named("Light Modern"))
  expect(theme.bg).toBe("#ffffff")
  expect(theme.panel).toBe("#f8f8f8")
  expect(styleColor("keyword")).toEqual(color("#0000ff"))
  expect(styleColor("function.method.call")).toEqual(color("#795e26"))
})

test("font styles of token rules become text attributes", () => {
  expect(styleAttributes("keyword")).toBe(0)
})
