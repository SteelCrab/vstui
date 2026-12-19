import { expect, test } from "bun:test"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, ManualClock, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { catFps, catFrames, catMotions, catRows, catSprite, catWidth } from "../src/pixel-cat"
import { applyTheme, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"

test("new chats cycle through every motion once and keep their choice when revisited", () => {
  const chats = new Conversations()
  const first = chats.active
  const order = [chats.catMotion(first)]
  for (let i = 1; i < 25; i++) {
    chats.start("claude", undefined, true)
    order.push(chats.catMotion(chats.active))
    expect(chats.catMotion(first)).toBe(order[0]!)
  }
  expect(new Set(order)).toEqual(new Set(catMotions))
  chats.start("claude", undefined, true)
  expect(chats.catMotion(chats.active)).toBe(order[0]!)
})

test("all 25 transparent sprites move, have distinct cycles and repeat at the same phase", () => {
  const cycles = new Set<string>()
  for (const motion of catMotions) {
    const frames = Array.from({ length: catFrames }, (_, i) => catSprite(motion, i))
    for (const [i, pixels] of frames.entries()) {
      expect(pixels).toHaveLength(catWidth * catRows * 2)
      expect(pixels).toMatch(/^[ #oswcp]+$/)
      expect(pixels).toContain(" ")
      expect(pixels).toContain("#")
      expect(catSprite(motion, i + catFrames)).toBe(pixels)
    }
    expect(new Set(frames).size).toBeGreaterThan(1)
    cycles.add(frames.join(""))
  }
  expect(cycles.size).toBe(25)
})

for (const mode of ["light", "dark"] as const) {
  test("the " + mode + " welcome cat loops in graphics and text mode and stops when hidden", async () => {
    const previous = currentTheme()
    const clock = new ManualClock()
    const t = await createTestRenderer({ width: 84, height: 26, clock })
    try {
      const preset = themePresets(mode).find(p => p.appearance.iconStyle === "cat")!
      applyTheme(loadTheme(userTheme("", preset)))
      const sessions = new Conversations()
      const chat = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), () => {})
      chat.visible = true
      chat.appearance = appearance()
      t.renderer.root.add(chat)
      const render = async () => {
        await t.renderOnce()
        await t.renderOnce()
        return t.captureCharFrame()
      }
      const image = () => chat.getChildren().find((child): child is ImageRenderable =>
        child instanceof ImageRenderable && child.width === 12 && !!child.source)
      const pixels = () => Buffer.from((image()?.source as NativeImage).raw("rgba8").data)
      setRendererCapabilities(t.renderer, { kitty_graphics: true })
      await render()
      expect(chat.animationFps).toBe(catFps)
      const start = pixels()
      let moved = false
      for (let i = 1; i <= catFrames; i++) {
        clock.setTime(i * 1000 / catFps)
        await t.renderOnce()
        if (!start.equals(pixels())) moved = true
      }
      expect(moved).toBe(true)
      expect(pixels()).toEqual(start)
      setRendererCapabilities(t.renderer, { kitty_graphics: false })
      expect(await render()).toContain("What would you like")
      expect(image()).toBeUndefined()
      const text = JSON.stringify(t.captureSpans().lines)
      let changed = false
      for (let i = 1; i <= catFrames; i++) {
        clock.setTime((i + catFrames) * 1000 / catFps)
        await t.renderOnce()
        if (JSON.stringify(t.captureSpans().lines) !== text) changed = true
      }
      expect(changed).toBe(true)
      expect(JSON.stringify(t.captureSpans().lines)).toBe(text)
      for (const options of [{ animateMascot: false }, { showMascot: false }, { iconStyles: { mark: "folded" } }]) {
        chat.appearance = appearance(options)
        await render()
        expect(chat.animationFps).toBeUndefined()
      }
      chat.appearance = appearance()
      chat.pickerBottom = chat.height
      await render()
      expect(chat.animationFps).toBeUndefined()
      chat.pickerBottom = 0
      t.resize(28, 12)
      await render()
      expect(chat.animationFps).toBeUndefined()
      t.resize(84, 26)
      await render()
      expect(chat.animationFps).toBe(catFps)
      const cat = currentTheme()
      applyTheme({ ...cat, icons: { mark: Array(16).fill("########........") } })
      expect(await render()).toContain("██████      ")
      expect(chat.animationFps).toBeUndefined()
      applyTheme(cat)
      await render()
      sessions.active.begin(1, "hello", null, 0)
      expect(await render()).toContain("hello")
      expect(chat.animationFps).toBeUndefined()
    } finally {
      await t.dispose()
      applyTheme(previous)
    }
  })
}
