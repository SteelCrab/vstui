import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, ManualClock, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { catMotions, catSprite } from "../src/pixel-cat"
import { mascotFps, mascotFrames, mascotPalette, mascotRows, mascotWidth, paintSprite } from "../src/pixel-mascot"
import { puppyAction, puppyCycle, puppyFps, puppyFrame, puppyFrames, puppyHeight, puppyMotions, puppyWidth } from "../src/pixel-puppy"
import { puppyCells } from "../src/puppy-composer"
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

function checkSprite(sprite: string, size: number, outline: string) {
  expect(sprite).toHaveLength(size)
  expect([...new Set(sprite)].every(key => key === " " || Object.hasOwn(mascotPalette, key))).toBe(true)
  expect(sprite).toContain(" ")
  expect(sprite).toContain(outline)
}

test("each cat has a distinct transparent animation that repeats at the same phase", () => {
  const cycles = new Set<string>()
  for (const motion of catMotions) {
    const frames = Array.from({ length: mascotFrames }, (_, i) => catSprite(motion, i))
    for (const [i, pixels] of frames.entries()) {
      checkSprite(pixels, mascotWidth * mascotRows * 2, "#")
      expect(catSprite(motion, i + mascotFrames)).toBe(pixels)
    }
    expect(new Set(frames).size).toBeGreaterThan(1)
    cycles.add(frames.join(""))
  }
  expect(cycles.size).toBe(25)
})

test("all 25 puppy loops meet at the same resting pose with no jump in position", () => {
  const resting = puppyFrame("wag", 0)
  const cycles = { 1: new Set<string>(), 3: new Set<string>(), 4: new Set<string>() }
  for (const motion of puppyMotions) {
    const frames = Array.from({ length: puppyFrames }, (_, i) => puppyFrame(motion, i))
    expect(frames[0]).toEqual(resting)
    expect(frames.at(-1)).toEqual(resting)
    for (const [i, frame] of frames.entries()) {
      expect(Math.abs(frame.travel)).toBeLessThanOrEqual(1)
      expect(puppyFrame(motion, i + puppyFrames)).toEqual(frame)
    }
    const sprites = frames.map(frame => frame.sprite)
    for (const block of [1, 3, 4] as const) {
      const cells = block === 1 ? sprites : sprites.map(sprite => puppyCells(sprite, block))
      const cols = puppyWidth / block
      const rows = Math.ceil(puppyHeight / (block * 2))
      for (const cell of cells) checkSprite(cell, cols * rows * 2, "u")
      expect(new Set(cells).size).toBeGreaterThan(1)
      cycles[block].add(cells.join(""))
    }
  }
  for (const set of Object.values(cycles)) expect(set.size).toBe(25)
})

test("any starting motion leads through all 25 activities and returns at the same phase", () => {
  for (const first of puppyMotions) {
    const start = puppyAction(first, 0)
    expect(start.motion).toBe(first)
    const sequence = puppyMotions.map((_, i) => puppyAction(first, i * puppyFrames).motion)
    expect(new Set(sequence)).toEqual(new Set(puppyMotions))
    expect(puppyAction(first, puppyCycle)).toEqual(start)
    const before = puppyAction(first, puppyCycle - 1)
    expect(before.motion).toBe(first)
    expect(before.frame + 1).toBe(start.frame)
  }
})

test("the graphics tile preserves every dot of the detailed coat and its transparent edges", () => {
  const { sprite } = puppyFrame("nap", 44)
  const canvas = createCanvas(puppyWidth, puppyHeight)
  paintSprite(canvas.getContext("2d"), sprite, puppyWidth, 1, 0, 0)
  const rgba = Array.from(sprite, ink => ink === " " ? "00000000" : mascotPalette[ink]!.slice(1) + "ff")
  expect(canvas.data()).toEqual(Buffer.from(rgba.join(""), "hex"))
})

test("the raised paw leaves both eyes visible above the nose in both text sizes", () => {
  for (const block of [3, 4] as const) {
    const cols = puppyWidth / block
    for (let i = 22; i <= 67; i++) {
      const cells = puppyCells(puppyFrame("paw", i).sprite, block)
      const dots = [...cells.matchAll(/k/g)].map(match => match.index)
      expect(dots).toHaveLength(3)
      const [left, right, nose] = dots
      expect(left! % cols).toBeLessThan(nose! % cols)
      expect(right! % cols).toBeGreaterThan(nose! % cols)
      expect(Math.floor(right! / cols)).toBeLessThan(Math.floor(nose! / cols))
    }
  }
})

test("the reclining Pomeranian closes its eye and breathes while its nose and paws stay put", () => {
  for (const block of [1, 3, 4] as const) {
    const at = (frame: number) => {
      const { sprite } = puppyFrame("nap", frame)
      return block === 1 ? sprite : puppyCells(sprite, block)
    }
    const awake = at(22)
    const asleep = at(38)
    const row = puppyWidth / block
    const padding = (puppyHeight / block) % 2
    const start = (padding + Math.floor(21 / block)) * row
    const end = (padding + Math.floor(27 / block)) * row
    const eye = (sprite: string) => sprite.slice(start, end)
    expect(eye(awake)).toContain("k")
    expect(eye(asleep)).not.toContain("k")
    expect(asleep).toContain("k")
    expect(asleep.lastIndexOf("k")).toBe(awake.lastIndexOf("k"))
    expect(asleep.slice(-row)).toContain("u")
    expect(asleep.slice(-row)).toBe(awake.slice(-row))
    const coat = (sprite: string) => [...sprite].filter((_, index) => index % row > row / 2)
    expect(coat(at(44))).not.toEqual(coat(asleep))
    expect(coat(at(44))).toEqual(coat(awake))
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
        child instanceof ImageRenderable && !!child.source &&
        ((child.width === 12 && child.height === 5) || (child.width === 10 && child.height === 3)))
      const pixels = () => Buffer.from((image()?.source as NativeImage).raw("rgba8").data)
      setRendererCapabilities(t.renderer, { kitty_graphics: true })
      await render()
      const fps = style === "puppy" ? puppyFps : mascotFps
      const cycle = style === "puppy" ? puppyCycle : mascotFrames
      expect(chat.animationFps).toBe(fps)
      const start = pixels()
      const other = style === "cat" ? "puppy" : "cat"
      chat.appearance = appearance({ iconStyles: { mark: other } })
      await render()
      expect(chat.animationFps).toBe(other === "puppy" ? puppyFps : mascotFps)
      expect(pixels().equals(start)).toBe(false)
      chat.appearance = appearance()
      await render()
      expect(pixels()).toEqual(start)
      let moved = false
      const step = style === "puppy" ? puppyFrames : 1
      for (let i = step; i <= cycle; i += step) {
        clock.setTime(i * 1000 / fps)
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
      for (let i = step; i <= cycle; i += step) {
        clock.setTime((i + cycle) * 1000 / fps)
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
      expect(chat.animationFps).toBe(fps)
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
      const conversation = await render()
      expect(conversation).toContain("hello")
      expect(chat.animationFps).toBe(style === "puppy" ? puppyFps : undefined)
      if (style === "puppy") expect(conversation).toContain("▀")
    } finally {
      await t.dispose()
      applyTheme(previous)
    }
  })
}

test("the puppy walks on the input edge, shrinks during chat and yields to controls", async () => {
  const previous = currentTheme()
  const clock = new ManualClock()
  const t = await createTestRenderer({ width: 88, height: 32, clock })
  try {
    const preset = themePresets("dark").find(p => p.appearance.iconStyle === "puppy")!
    applyTheme(loadTheme(userTheme("", preset)))
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const sessions = new Conversations()
    const chat = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), () => {})
    chat.visible = true
    chat.appearance = appearance()
    t.renderer.root.add(chat)
    for (let i = 0; i < puppyMotions.length && sessions.puppyMotion(sessions.active) !== "walk"; i++) {
      sessions.start("claude", undefined, true)
    }
    const first = sessions.active
    const render = async () => {
      await t.renderOnce()
      await t.renderOnce()
    }
    const puppy = () => chat.getChildren().find((child): child is ImageRenderable =>
      child instanceof ImageRenderable && !!child.source &&
      ((child.width === 10 && child.height === 3) || (child.width === 8 && child.height === 2)))
    const onRim = (height: number) => {
      const art = puppy()!
      const input = chat.anchor("chat")
      expect(art.width).toBe(height === 3 ? 10 : 8)
      expect(art.height).toBe(height)
      expect(art.y + art.height).toBe(input.y)
      expect(art.x).toBeGreaterThanOrEqual(input.x)
      expect(art.x + art.width).toBeLessThanOrEqual(input.x + input.width)
      const band = t.captureCharFrame().split("\n").slice(art.y, art.y + height)
      for (const row of band) {
        // The native terminal's preview and image must move on the same tick.
        expect(row.slice(0, art.x).trim()).toBe("")
        expect(row.slice(art.x + art.width).trim()).toBe("")
      }
      return art.x
    }
    await render()
    const origin = onRim(3)
    for (let i = 1; i <= 18; i++) {
      clock.setTime(i * 1000 / puppyFps)
      await t.renderOnce()
      onRim(3)
    }
    expect(onRim(3)).toBeLessThan(origin)
    const before = chat.anchor("chat").y
    first.input.set("one\ntwo\nthree\nfour")
    await render()
    expect(chat.anchor("chat").y).toBeLessThan(before)
    onRim(3)
    first.input.set("")
    first.begin(1, "hello", null, Date.now())
    await render()
    onRim(2)
    expect(chat.animationFps).toBe(puppyFps)
    const pixels = () => Buffer.from((puppy()!.source as NativeImage).raw("rgba8").data)
    const saved = pixels()
    chat.popup = { left: chat.x, top: chat.anchor("chat").y - 1, width: chat.width, height: 2 }
    await render()
    expect(puppy()).toBeUndefined()
    expect(chat.animationFps).toBeUndefined()
    clock.setTime(5000)
    await render()
    expect(puppy()).toBeUndefined()
    chat.popup = undefined
    first.input.set("queue next")
    await render()
    expect(puppy()).toBeUndefined()
    first.input.set("")
    first.question = { question: "Continue?", options: ["Yes", "No"] }
    await render()
    expect(puppy()).toBeUndefined()
    first.question = undefined
    await render()
    onRim(2)
    expect(pixels()).toEqual(saved)
    sessions.start("claude", undefined, true)
    await render()
    onRim(3)
    clock.setTime(6000)
    await render()
    sessions.active = first
    await render()
    onRim(2)
    expect(pixels()).toEqual(saved)
    clock.setTime(7000)
    await render()
    expect(pixels().equals(saved)).toBe(false)
    t.resize(42, 18)
    await render()
    onRim(2)
    t.resize(42, 15)
    await render()
    expect(puppy()).toBeUndefined()
    expect(chat.animationFps).toBeUndefined()
  } finally {
    await t.dispose()
    applyTheme(previous)
  }
})
