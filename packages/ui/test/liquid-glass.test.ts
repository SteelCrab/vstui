import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { ChatTabs } from "../src/chat-tabs"
import { loadTheme, themeTemplate, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { applyTheme, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"
import { surfaceBox } from "../src/workspace-graphic"

const original = currentTheme()
let active: TestRendererSetup | undefined
afterEach(async () => {
  await active?.dispose()
  active = undefined
  applyTheme(original)
})

for (const type of ["light", "dark"] as const) {
  test(type + " Liquid Glass JSON controls the reflection independently of the theme name and icon pack", () => {
    const preset = themePresets(type).find(p => p.name === "Liquid Glass " + (type === "dark" ? "Dark" : "Light"))!
    const source = userTheme("", preset)
    const sheet = loadTheme(source)
    expect(sheet.workspace.glass).toBe(type === "dark" ? "#c2e4ff" : "#ffffff")
    expect(sheet.appearance.toolbar).toBe("dock")
    const copy = themeTemplate(source)
    copy.name = "Personal"
    copy.colors["vstui.glass"] = "#fed"
    expect(loadTheme(userTheme("", copy)).workspace.glass).toBe("#ffeedd")
    for (const disabled of ["#0000", "#ffffff00"]) {
      copy.colors["vstui.glass"] = disabled
      const flat = loadTheme(userTheme("", copy))
      expect(flat.errors).toEqual([])
      expect(flat.workspace.glass).toBeUndefined()
      expect(flat.workspace["composer.background"]).toBe(sheet.workspace["composer.background"])
    }
    delete copy.colors["vstui.glass"]
    expect(loadTheme(userTheme("", copy)).workspace.glass).toBeUndefined()
  })
}

test("a sheet has a reflected rim, quiet center and no pixels outside its box", () => {
  function render(glass?: string) {
    const canvas = createCanvas(128, 110)
    const ctx = canvas.getContext("2d")
    surfaceBox(ctx, 4, 10, 120, 90, 20, "#1b344f", glass)
    const pixels = canvas.data()
    return (x: number, y: number) => pixels.toString("hex", (y * 128 + x) * 4, (y * 128 + x) * 4 + 4)
  }
  const flat = render()
  const glass = render("#c2e4ff")
  expect(glass(64, 55)).toBe("1b344fff")
  expect(flat(64, 10)).toBe(flat(64, 55))
  expect(glass(64, 10)).not.toBe(flat(64, 10))
  expect(glass(64, 14)).not.toBe(glass(64, 10))
  expect(glass(64, 14)).not.toBe(glass(64, 55))
  expect(glass(64, 9)).toBe("00000000")
  expect(glass(4, 10)).toBe("00000000")
})

function images(view: Renderable) {
  return (view.getChildren() as Renderable[]).filter((c): c is ImageRenderable => c instanceof ImageRenderable && !!c.source)
}

test("live theme changes refresh cached tabs and the four edges never cover editable text", async () => {
  const ui = active = await createTestRenderer({ width: 120, height: 34 })
  setRendererCapabilities(ui.renderer, { kitty_graphics: true })
  const preset = themePresets("light").find(p => p.name === "Liquid Glass Light")!
  const glass = loadTheme(userTheme("", preset))
  applyTheme(glass)
  const sessions = new Conversations()
  const tabs = new ChatTabs(ui.renderer, () => {}, true)
  const chat = new ChatWorkspace(ui.renderer, sessions, iconSet(undefined), () => {})
  tabs.visible = chat.visible = true
  tabs.appearance = chat.appearance = appearance()
  tabs.height = 3
  tabs.sync(sessions.chats, sessions.active)
  chat.hasFocus = true
  sessions.active.input.set("한글 draft")
  ui.renderer.root.add(tabs)
  ui.renderer.root.add(chat)
  async function render() {
    await ui.renderOnce()
    await ui.renderOnce()
    return ui.captureCharFrame()
  }
  await render()
  const cursor = ui.renderer.getCursorState()
  const y = cursor.y - 1
  const x = cursor.x - 1 - Bun.stringWidth("한글 draft")
  expect(cursor.visible).toBe(true)
  expect(y).toBeGreaterThan(0)
  const bars = () => images(chat).filter(view => view.height === 1 && view.width === chat.appearance.chatWidth)
  expect(bars().map(view => view.y)).toEqual([y - 1, y + 3])
  expect(images(chat).filter(view => view.width === 2 && view.height === 3)).toHaveLength(2)
  const covering = () => images(chat).filter(view => view.x <= x && x < view.x + view.width && view.y <= y && y < view.y + view.height)
  // Only the Korean text itself can occupy these cells. Glass edges must stay outside.
  expect(covering().map(v => [v.x, v.y, v.width, v.height])).toEqual([[x, y, Bun.stringWidth("한글 draft"), 1]])
  const tool = images(tabs)[0]!
  const originalTool = tool.source
  const pixels = () => Buffer.from((tool.source as NativeImage).raw("rgba8").data)
  const lit = pixels()
  await render()
  expect(tool.source).toBe(originalTool)
  applyTheme({ ...glass, workspace: { ...glass.workspace, glass: undefined } })
  await render()
  expect(covering().map(v => v.width)).toEqual([Bun.stringWidth("한글 draft")])
  expect(tool.source).not.toBe(originalTool)
  expect(pixels().equals(lit)).toBe(false)
  expect(bars()).toHaveLength(0)
  applyTheme(glass)
  await render()
  expect(pixels().equals(lit)).toBe(true)
  expect(bars()).toHaveLength(2)
  chat.popup = { left: x, top: y, width: 10, height: 3 }
  await render()
  expect(bars()).toHaveLength(0)
  chat.popup = undefined
  setRendererCapabilities(ui.renderer, { kitty_graphics: false })
  const plain = await render()
  expect(plain).toContain("한글 draft")
  expect(plain).toContain("+")
  expect(images(tabs)).toHaveLength(0)
  expect(bars()).toHaveLength(0)
})

test("a multiline glass composer keeps the Dock gap, provider and bottom rim fixed as the draft grows", async () => {
  const ui = active = await createTestRenderer({ width: 120, height: 30 })
  setRendererCapabilities(ui.renderer, { kitty_graphics: true })
  applyTheme(loadTheme(userTheme("", themePresets("light").find(p => p.name === "Liquid Glass Light")!)))
  const chats = new Conversations()
  const chat = new ChatWorkspace(ui.renderer, chats, iconSet(undefined), () => {})
  chat.visible = chat.hasFocus = true
  chat.appearance = appearance()
  chats.active.begin(1, "previous", null, 0)
  chats.active.apply(1, { type: "done", ok: true, stopped: false })
  ui.renderer.root.add(chat)
  const render = async (draft: string) => {
    chats.active.input.set(draft)
    chat.requestRender()
    await ui.renderOnce()
    await ui.renderOnce()
    const rows = ui.captureCharFrame().split("\n")
    const bars = images(chat).filter(v => v.width === chat.appearance.chatWidth && v.height === 1)
    const [top, bottom] = bars.map(v => v.y)
    const controls = images(chat).filter(v => v.height === 2).map(v => v.y)
    return { rows, top: top!, bottom: bottom!, controls, cursor: ui.renderer.getCursorState() }
  }
  const first = await render("word")
  const draft = await render("first\n둘\n\nlast")
  expect(draft.top).toBe(first.top - 3)
  expect(draft.bottom).toBe(first.bottom)
  expect(draft.controls).toEqual(first.controls)
  expect(draft.rows[draft.top - 2]?.trim()).toBe("")
  expect(draft.rows[draft.top + 1]).toContain("first")
  const korean = images(chat).filter(v => v.height === 1 && v.y === draft.top + 2)
  expect(korean.map(v => [v.x, v.width])).toEqual([[draft.rows[draft.top + 1]!.indexOf("first"), Bun.stringWidth("둘")]])
  expect(draft.rows[draft.top + 4]).toContain("last")
  expect(draft.cursor).toMatchObject({ y: draft.top + 5, x: first.cursor.x, visible: true })
  expect(images(chat).filter(v => v.width === 2 && v.height === 6)).toHaveLength(2)
  const scrolled = await render("one\ntwo\nthree\nfour\nfive")
  expect(scrolled.top).toBe(draft.top)
  expect(scrolled.rows[scrolled.top + 4]).toContain("five")
  expect((await render("word")).top).toBe(first.top)
})
