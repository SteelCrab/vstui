import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, ManualClock, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { catMotions, catSprite } from "../src/pixel-cat"
import { mascotFps, mascotFrames, mascotPalette, mascotRows, mascotWidth, paintPixelMascot } from "../src/pixel-mascot"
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

function checkCycles<T extends string>(
  motions: readonly T[],
  sprite: (motion: T, frame: number, density: 1 | 2) => string,
  outline: string,
  density: 1 | 2 = 1,
) {
  const cycles = new Set<string>()
  for (const motion of motions) {
    const frames = Array.from({ length: mascotFrames }, (_, i) => sprite(motion, i, density))
    for (const [i, pixels] of frames.entries()) {
      expect(pixels).toHaveLength(mascotWidth * mascotRows * 2 * density * density)
      expect([...new Set(pixels)].every(key => key === " " || Object.hasOwn(mascotPalette, key))).toBe(true)
      expect(pixels).toContain(" ")
      expect(pixels).toContain(outline)
      expect(sprite(motion, i + mascotFrames, density)).toBe(pixels)
    }
    expect(new Set(frames).size).toBeGreaterThan(1)
    cycles.add(frames.join(""))
  }
  expect(cycles.size).toBe(25)
}

test("each mascot has 25 distinct transparent animations that repeat at the same phase", () => {
  checkCycles(catMotions, catSprite, "#")
  checkCycles(puppyMotions, puppySprite, "u")
  checkCycles(puppyMotions, puppySprite, "u", 2)
})

test("the graphics tile preserves every dot of the detailed coat and its transparent edges", () => {
  const sprite = puppySprite("nap", 0, 2)
  const canvas = createCanvas(mascotWidth * 2, mascotRows * 4)
  paintPixelMascot(canvas.getContext("2d"), canvas.width, canvas.height, sprite, 2)
  const rgba = Array.from(sprite, ink => ink === " " ? "00000000" : mascotPalette[ink]!.slice(1) + "ff")
  expect(canvas.data()).toEqual(Buffer.from(rgba.join(""), "hex"))
})

test("the reclining Pomeranian closes its eye and breathes while its nose and paws stay put", () => {
  for (const density of [1, 2] as const) {
    const awake = puppySprite("nap", 0, density)
    const asleep = puppySprite("nap", 10, density)
    const logicalRow = mascotWidth * density * density
    expect(awake.slice(0, 5 * logicalRow)).not.toBe(asleep.slice(0, 5 * logicalRow))
    expect(awake.slice(6 * logicalRow, 9 * logicalRow)).toContain("k")
    expect(asleep.slice(6 * logicalRow, 9 * logicalRow)).not.toContain("k")
    expect(awake.slice(10 * logicalRow)).toContain("k")
    expect(asleep.lastIndexOf("k")).toBe(awake.lastIndexOf("k"))
    expect(asleep.slice(-2 * logicalRow)).toBe(awake.slice(-2 * logicalRow))
    expect(puppySprite("nap", mascotFrames - 1, density)).toBe(awake)
  }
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
