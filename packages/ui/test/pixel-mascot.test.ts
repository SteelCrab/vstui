import { expect, test } from "bun:test"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, ManualClock, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { catMotions, catSprite } from "../src/pixel-cat"
import { mascotFps, mascotFrames, mascotPalette, mascotRows, mascotWidth } from "../src/pixel-mascot"
import { puppyMotions, puppySprite } from "../src/pixel-puppy"
import { applyTheme, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"

test("new chats cycle through both sets of motions independently and keep their choices", () => {
  const chats = new Conversations()
  const first = chats.active
  const cats = [chats.catMotion(first)]
  const puppies = [chats.puppyMotion(first)]
  for (let i = 1; i < 25; i++) {
    chats.start("claude", undefined, true)
    cats.push(chats.catMotion(chats.active))
    expect(chats.catMotion(first)).toBe(cats[0]!)
  }
  expect(new Set(cats)).toEqual(new Set(catMotions))
  chats.start("claude", undefined, true)
  expect(chats.catMotion(chats.active)).toBe(cats[0]!)
  for (let i = 1; i < 25; i++) {
    puppies.push(chats.puppyMotion(chats.active))
    expect(chats.puppyMotion(first)).toBe(puppies[0]!)
    chats.start("claude", undefined, true)
  }
  expect(new Set(puppies)).toEqual(new Set(puppyMotions))
  expect(chats.puppyMotion(chats.active)).toBe(puppies[0]!)
})

function checkCycles<T extends string>(motions: readonly T[], sprite: (motion: T, frame: number) => string) {
  const cycles = new Set<string>()
  for (const motion of motions) {
    const frames = Array.from({ length: mascotFrames }, (_, i) => sprite(motion, i))
    for (const [i, pixels] of frames.entries()) {
      expect(pixels).toHaveLength(mascotWidth * mascotRows * 2)
      expect([...new Set(pixels)].every(key => key === " " || Object.hasOwn(mascotPalette, key))).toBe(true)
      expect(pixels).toContain(" ")
      expect(pixels).toContain("#")
      expect(sprite(motion, i + mascotFrames)).toBe(pixels)
    }
    expect(new Set(frames).size).toBeGreaterThan(1)
    cycles.add(frames.join(""))
  }
  expect(cycles.size).toBe(25)
}

test("each mascot has 25 distinct transparent animations that repeat at the same phase", () => {
  checkCycles(catMotions, catSprite)
  checkCycles(puppyMotions, puppySprite)
})

for (const style of ["cat", "puppy"] as const) for (const mode of ["light", "dark"] as const) {
  test(`the ${mode} welcome ${style} loops in graphics and text mode and stops when hidden`, async () => {
    const previous = currentTheme()
    const clock = new ManualClock()
    const t = await createTestRenderer({ width: 84, height: 26, clock })
    try {
      const preset = themePresets(mode).find(p => p.appearance.iconStyle === style)!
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
      expect(chat.animationFps).toBe(mascotFps)
      const start = pixels()
      const other = style === "cat" ? "puppy" : "cat"
      chat.appearance = appearance({ iconStyles: { mark: other } })
      await render()
      expect(chat.animationFps).toBe(mascotFps)
      expect(pixels().equals(start)).toBe(false)
      chat.appearance = appearance()
      await render()
      expect(pixels()).toEqual(start)
      let moved = false
      for (let i = 1; i <= mascotFrames; i++) {
        clock.setTime(i * 1000 / mascotFps)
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
      for (let i = 1; i <= mascotFrames; i++) {
        clock.setTime((i + mascotFrames) * 1000 / mascotFps)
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
      expect(chat.animationFps).toBe(mascotFps)
      const presetTheme = currentTheme()
      applyTheme({ ...presetTheme, type: "hc" })
      await render()
      expect(chat.animationFps).toBeUndefined()
      applyTheme({ ...presetTheme, icons: { mark: Array(16).fill("########........") } })
      expect(await render()).toContain("██████      ")
      expect(chat.animationFps).toBeUndefined()
      applyTheme(presetTheme)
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
