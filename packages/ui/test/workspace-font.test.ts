import { afterEach, expect, test } from "bun:test"
import { GlobalFonts } from "@napi-rs/canvas"
import { BoxRenderable, ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { appearance } from "../src/chat-appearance"
import { loadTheme, themeTemplate, userTheme } from "../src/color-theme"
import { applyTheme, currentTheme } from "../src/theme"
import { font, setWorkspaceFont, workspaceFonts, WorkspaceGraphic } from "../src/workspace-graphic"
import { isFontFamily, parseAppearance } from "../src/workspace-layout"

const original = currentTheme()
afterEach(() => {
  setWorkspaceFont({})
  applyTheme(original)
})

test("a JSON theme can choose a UI font and user settings can override the size independently", () => {
  const theme = userTheme("mint.json", {
    name: "Mint", type: "light", appearance: { fontFamily: "나눔고딕", fontScale: 95 },
  })
  expect(theme.definition.errors).toEqual([])
  expect(themeTemplate(theme)).toMatchObject({ appearance: { fontFamily: "나눔고딕", fontScale: 95 } })
  applyTheme(loadTheme(theme))
  setWorkspaceFont(appearance())
  expect(font(20, 650)).toStartWith('650 19px "나눔고딕", system-ui, ')
  setWorkspaceFont(appearance({ fontScale: 120 }))
  expect(font(20)).toStartWith('500 24px "나눔고딕", system-ui, ')
  setWorkspaceFont(appearance({ fontFamily: "Noto Sans CJK KR", fontScale: 85 }))
  expect(font(20)).toStartWith('500 17px "Noto Sans CJK KR", system-ui, ')
  setWorkspaceFont({})
  expect(font(20)).toBe('500 20px system-ui, "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif')
})

test("a menu row can preview a font or size without changing the rest of the workspace", () => {
  setWorkspaceFont({ fontFamily: "Inter", fontScale: 110 })
  expect(font(20, 650, { family: "나눔고딕" })).toStartWith('650 22px "나눔고딕", ')
  expect(font(20, 650, { scale: 95 })).toStartWith('650 19px "Inter", ')
  expect(font(20, 650, {})).toStartWith("650 22px system-ui, ")
  expect(font(20, 650, { family: "Noto Sans", scale: 100 })).toStartWith('650 20px "Noto Sans", ')
  expect(font(20, 650)).toStartWith('650 22px "Inter", ')
})

test("invalid font names and scales are ignored without losing other theme choices", () => {
  for (const fontFamily of ["", " Font", ".Hidden", "x\n", "a,b", 'x"y', "../font", "a".repeat(97), 12, ["Arial"]]) {
    expect(parseAppearance({ fontFamily, toolbar: "bottom" })).toEqual({ toolbar: "bottom" })
  }
  for (const fontScale of [84, 121, 98.5, "90", NaN]) {
    expect(parseAppearance({ fontScale, fontFamily: "Apple SD Gothic Neo" })).toEqual({ fontFamily: "Apple SD Gothic Neo" })
  }
  const theme = userTheme("invalid.json", {
    name: "Invalid", type: "dark", appearance: { fontFamily: "../path", fontScale: -1, iconStyle: "folded" },
  })
  expect(theme.definition.errors).toHaveLength(2)
  expect(loadTheme(theme).appearance).toEqual({ iconStyle: "folded" })
})

test("the font picker lists installed, selectable families once each", () => {
  const families = workspaceFonts()
  expect(families.length).toBe(new Set(families).size)
  const installed = new Set(GlobalFonts.families.map(item => item.family).filter(isFontFamily))
  expect(new Set(families)).toEqual(installed)
})

test("changing only font settings repaints the same Korean and English control, then reuses the image", async () => {
  const screen = await createTestRenderer({ width: 52, height: 12 })
  setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const parent = new BoxRenderable(screen.renderer, { width: 40, height: 4 })
  screen.renderer.root.add(parent)
  const graphic = new WorkspaceGraphic(screen.renderer, parent, true)
  let paints = 0
  function draw() {
    graphic.draw(0, 0, 40, 4, "same content", (ctx, w, h) => {
      paints++
      ctx.font = font(18)
      ctx.fillText("Claude Code 새 채팅", 10, h / 2, w - 20)
    })
    const image = parent.getChildren().find(child => child instanceof ImageRenderable)
    if (!image?.source) throw new Error("Missing font preview")
    return Buffer.from((image.source as NativeImage).raw("rgba8").data)
  }
  try {
    const initial = draw()
    setWorkspaceFont({ fontScale: 100 })
    draw()
    expect(paints).toBe(1)
    setWorkspaceFont({ fontScale: 120 })
    const larger = draw()
    expect(larger.equals(initial)).toBe(false)
    expect(paints).toBe(2)
    setWorkspaceFont({ fontFamily: "Unavailable Font For Test", fontScale: 120 })
    const fallback = draw()
    expect(fallback.some(byte => byte > 0)).toBe(true)
    expect(paints).toBe(3)
    draw()
    expect(paints).toBe(3)
    setWorkspaceFont({})
    expect(draw().equals(initial)).toBe(true)
  } finally {
    graphic.dispose()
    await screen.dispose()
  }
})
