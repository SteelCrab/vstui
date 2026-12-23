import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, ManualClock, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { iconSet } from "../src/panels"
import { catFrame, catMotions } from "../src/pixel-cat"
import { mascotFps, mascotFrames, mascotHeight, mascotPalette, mascotWidth, paintSprite, type MascotFrame } from "../src/pixel-mascot"
import { puppyFrame, puppyMotions } from "../src/pixel-puppy"
import { snowmanFrame, snowmanMotions } from "../src/pixel-snowman"
import { mascotAction } from "../src/mascot-motion"
import { mascotCells } from "../src/mascot-composer"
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

function checkSprite(sprite: string, size: number) {
  expect(sprite).toHaveLength(size)
  expect([...new Set(sprite)].every(key => key === " " || Object.hasOwn(mascotPalette, key))).toBe(true)
  expect(sprite).toContain(" ")
  expect(sprite).toMatch(/[uz]/)
}

function checkLoops<T extends string>(motions: readonly T[], render: (motion: T, frame: number) => MascotFrame) {
  const resting = render(motions[0]!, 0)
  expect(resting.travel).toBe(0)
  const openingPoses = { [mascotWidth]: new Set<string>(), 16: new Set<string>(), 12: new Set<string>() }
  for (const motion of motions) {
    const opening = mascotAction(motions, motion, 0)
    const frames = Array.from({ length: mascotFrames }, (_, i) => render(motion, i))
    expect(frames[0]).toEqual(resting)
    expect(frames.at(-1)).toEqual(resting)
    for (const [i, frame] of frames.entries()) {
      expect(Math.abs(frame.travel)).toBeLessThanOrEqual(1)
      expect(render(motion, i + mascotFrames)).toEqual(frame)
    }
    const sprites = frames.map(frame => frame.sprite)
    for (const cols of [mascotWidth, 16, 12] as const) {
      const cells = cols === mascotWidth ? sprites : sprites.map(sprite => mascotCells(sprite, cols))
      const rows = Math.ceil(mascotHeight * cols / mascotWidth / 2)
      for (const cell of cells) checkSprite(cell, cols * rows * 2)
      expect(new Set(cells).size).toBeGreaterThan(1)
      openingPoses[cols].add(cells[opening.frame]!)
    }
  }
  for (const poses of Object.values(openingPoses)) expect(poses.size).toBe(motions.length)
}

test("25 cat loops open on distinct poses and meet at rest in graphics and both text sizes", () => {
  checkLoops(catMotions, catFrame)
})

test("25 puppy loops open on distinct poses and meet at rest in graphics and both text sizes", () => {
  checkLoops(puppyMotions, puppyFrame)
})

test("every snowman loop opens on a distinct pose and meets at rest in graphics and both text sizes", () => {
  checkLoops(snowmanMotions, snowmanFrame)
})

test("the snowman shows both eyes above its carrot in both text sizes", () => {
  for (const cols of [16, 12] as const) {
    const cells = mascotCells(snowmanFrame("wave", 0).sprite, cols)
    const face = cells.slice(0, cells.indexOf("G"))
    const nose = face.lastIndexOf("C")
    const dots = [...face.matchAll(/k/g)].map(match => match.index)
    expect(nose).toBeGreaterThan(0)
    expect(dots.length).toBeGreaterThanOrEqual(2)
    expect(Math.min(...dots.map(i => i % cols))).toBeLessThan(face.indexOf("C") % cols)
    expect(Math.max(...dots.map(i => i % cols))).toBeGreaterThan(nose % cols)
  }
})

test("each new chat with a snowman starts with another motion and keeps it", () => {
  const chats = new Conversations()
  const first = chats.active
  const picks = [chats.snowmanMotion(first)]
  for (let i = 1; i < snowmanMotions.length; i++) {
    chats.start("claude", undefined, true)
    picks.push(chats.snowmanMotion(chats.active))
  }
  expect(new Set(picks)).toEqual(new Set(snowmanMotions))
  expect(chats.snowmanMotion(first)).toBe(picks[0]!)
})

for (const [style, motions] of [["cat", catMotions], ["puppy", puppyMotions], ["snowman", snowmanMotions]] as const) test(`every ${style} starting pose cycles through each activity`, () => {
  const cycle = motions.length * mascotFrames
  for (const first of motions) {
    const start = mascotAction(motions, first, 0)
    expect(start.motion).toBe(first)
    const sequence = motions.map((_, i) => mascotAction(motions, first, i * mascotFrames).motion)
    expect(new Set(sequence)).toEqual(new Set(motions))
    expect(mascotAction(motions, first, cycle)).toEqual(start)
    const before = mascotAction(motions, first, cycle - 1)
    expect(before.motion).toBe(first)
    expect(before.frame + 1).toBe(start.frame)
  }
})

test("the graphics tile preserves every coat color and its transparent edges", () => {
  for (const { sprite } of [catFrame("nap", 44), puppyFrame("nap", 44), snowmanFrame("nap", 44)]) {
    const canvas = createCanvas(mascotWidth, mascotHeight)
    paintSprite(canvas.getContext("2d"), sprite, mascotWidth, 1, 0, 0)
    const rgba = Array.from(sprite, ink => ink === " " ? "00000000" : mascotPalette[ink]!.slice(1) + "ff")
    expect(canvas.data()).toEqual(Buffer.from(rgba.join(""), "hex"))
  }
})

for (const style of ["cat", "puppy"] as const) test(`the ${style}'s raised paw leaves both eyes visible above the nose in both text sizes`, () => {
  for (const cols of [16, 12] as const) {
    for (let i = 22; i <= 67; i++) {
      const frame = style === "cat" ? catFrame("wave", i) : puppyFrame("paw", i)
      const cells = mascotCells(frame.sprite, cols)
      const dots = [...cells.matchAll(/k/g)].map(match => match.index)
      expect(dots).toHaveLength(3)
      const [first, second, nose] = dots
      expect(Math.min(first! % cols, second! % cols)).toBeLessThan(nose! % cols)
      expect(Math.max(first! % cols, second! % cols)).toBeGreaterThan(nose! % cols)
      expect(Math.floor(second! / cols)).toBeLessThan(Math.floor(nose! / cols))
    }
  }
})

test("the sleeping kitten closes both eyes and breathes without sliding its nose or front paws", () => {
  for (const cols of [mascotWidth, 16, 12] as const) {
    const at = (frame: number) => {
      const { sprite } = catFrame("nap", frame)
      return cols === mascotWidth ? sprite : mascotCells(sprite, cols)
    }
    const coat = (sprite: string) => [...sprite.slice(sprite.length / 2)].filter((_, index) => index % cols >= cols * 2 / 3)
    const exhale = at(30)
    const inhale = at(40)
    expect(at(14).match(/k/g)).toHaveLength(3)
    expect(exhale.match(/k/g)).toHaveLength(1)
    expect(inhale.indexOf("k")).toBe(exhale.indexOf("k"))
    expect(exhale.slice(-cols)).toContain("u")
    expect(inhale.slice(-cols)).toBe(exhale.slice(-cols))
    expect(coat(inhale)).not.toEqual(coat(exhale))
    expect(coat(at(62))).toEqual(coat(exhale))
  }
})

test("the kitten keeps a paw on the rim through a walk, a stalk and a turn", () => {
  for (const motion of ["walk", "sneak", "spin"] as const) {
    for (let t = 0; t < mascotFrames; t++) {
      expect(catFrame(motion, t).sprite.slice(-mascotWidth).trim()).not.toBe("")
    }
  }
})

test("the reclining Pomeranian closes its eye and breathes while its nose and paws stay put", () => {
  for (const cols of [mascotWidth, 16, 12] as const) {
    const at = (frame: number) => {
      const { sprite } = puppyFrame("nap", frame)
      return cols === mascotWidth ? sprite : mascotCells(sprite, cols)
    }
    const awake = at(22)
    const asleep = at(38)
    expect(awake.match(/k/g)).toHaveLength(2)
    expect(asleep.match(/k/g)).toHaveLength(1)
    expect(asleep.lastIndexOf("k")).toBe(awake.lastIndexOf("k"))
    expect(asleep.slice(-cols)).toContain("u")
    expect(asleep.slice(-cols)).toBe(awake.slice(-cols))
    const coat = (sprite: string) => [...sprite].filter((_, index) => index % cols > cols / 2)
    expect(coat(at(44))).not.toEqual(coat(asleep))
    expect(coat(at(44))).toEqual(coat(awake))
  }
})

// The snowman's preset has a moving backdrop of its own.
const plain = { showSnow: false, showWinterScene: false }

for (const style of ["cat", "puppy", "snowman"] as const) for (const mode of ["light", "dark"] as const) {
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
      chat.appearance = appearance(plain)
      t.renderer.root.add(chat)
      const render = async () => {
        await t.renderOnce()
        await t.renderOnce()
        return t.captureCharFrame()
      }
      const image = () => chat.getChildren().find((child): child is ImageRenderable =>
        child instanceof ImageRenderable && !!child.source && child.width === 10 && child.height === 3)
      const pixels = () => Buffer.from((image()?.source as NativeImage).raw("rgba8").data)
      setRendererCapabilities(t.renderer, { kitty_graphics: true })
      await render()
      const cycle = (style === "snowman" ? snowmanMotions : catMotions).length * mascotFrames
      expect(chat.animationFps).toBe(mascotFps)
      const start = pixels()
      const other = style === "cat" ? "puppy" : "cat"
      chat.appearance = appearance({ ...plain, iconStyles: { mark: other } })
      await render()
      expect(chat.animationFps).toBe(mascotFps)
      expect(pixels().equals(start)).toBe(false)
      chat.appearance = appearance(plain)
      await render()
      expect(pixels()).toEqual(start)
      let moved = false
      for (let i = mascotFrames; i <= cycle; i += mascotFrames) {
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
      for (let i = mascotFrames; i <= cycle; i += mascotFrames) {
        clock.setTime((i + cycle) * 1000 / mascotFps)
        await t.renderOnce()
        if (JSON.stringify(t.captureSpans().lines) !== text) changed = true
      }
      expect(changed).toBe(true)
      expect(JSON.stringify(t.captureSpans().lines)).toBe(text)
      for (const options of [{ animateMascot: false }, { showMascot: false }, { iconStyles: { mark: "folded" } }]) {
        chat.appearance = appearance({ ...plain, ...options })
        await render()
        expect(chat.animationFps).toBeUndefined()
      }
      chat.appearance = appearance(plain)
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
      const conversation = await render()
      expect(conversation).toContain("hello")
      expect(chat.animationFps).toBe(mascotFps)
      expect(conversation).toContain("▀")
    } finally {
      await t.dispose()
      applyTheme(previous)
    }
  })
}

function checkDots(image: NativeImage, sprite: string, dot: number) {
  const { data, width, height, stride } = image.raw("rgba8")
  const left = Math.floor((width - mascotWidth * dot) / 2)
  const top = Math.floor((height - mascotHeight * dot) / 2)
  const pixels = Buffer.from(data)
  const background = pixels.readUInt32BE()
  const expected = Buffer.alloc(pixels.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const col = Math.floor((x - left) / dot)
      const row = Math.floor((y - top) / dot)
      const ink = col >= 0 && col < mascotWidth ? mascotPalette[sprite[row * mascotWidth + col]!] : undefined
      expected.writeUInt32BE(ink ? parseInt(ink.slice(1) + "ff", 16) : background, y * stride + x * 4)
    }
  }
  expect(pixels.equals(expected)).toBe(true)
}

for (const style of ["cat", "puppy", "snowman"] as const) test(`the ${style} uses whole square dots in the marks and both composer sizes`, async () => {
  const previous = currentTheme()
  const t = await createTestRenderer({ width: 68, height: 24, clock: new ManualClock() })
  try {
    const preset = themePresets(style === "cat" ? "light" : "dark").find(p => p.appearance.iconStyle === style)!
    applyTheme(loadTheme(userTheme("", preset)))
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const sessions = new Conversations()
    const chat = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), () => {})
    chat.visible = true
    t.renderer.root.add(chat)
    const wave = style === "puppy" ? "paw" : "wave"
    const pick = sessions[`${style}Motion`]
    for (let i = 0; i < 25 && pick(sessions.active) !== wave; i++) sessions.start("claude", undefined, true)
    const pose = (frame: number) =>
      (style === "cat" ? catFrame("wave", frame) : style === "puppy" ? puppyFrame("paw", frame) : snowmanFrame("wave", frame)).sprite
    const image = async (cols: number, rows: number) => {
      await t.renderOnce()
      await t.renderOnce()
      const art = chat.getChildren().find((child): child is ImageRenderable =>
        child instanceof ImageRenderable && child.width === cols && child.height === rows && child.image?.width === 9 * cols)
      if (!art?.image) throw new Error(`Missing ${style} image at ${cols} by ${rows}`)
      expect(art.image.height).toBe(rows * 18)
      return art.image
    }
    chat.appearance = appearance({ ...plain, animateMascot: false })
    checkDots(await image(12, 5), pose(0), 4)
    expect(chat.animationFps).toBeUndefined()
    chat.appearance = appearance(plain)
    checkDots(await image(10, 3), pose(30), 3)
    sessions.active.begin(1, "hello", null, 0)
    sessions.active.apply(1, { type: "text", text: "Hi!" })
    sessions.active.apply(1, { type: "done", ok: true, stopped: false })
    checkDots(await image(8, 2), pose(30), 2)
    checkDots(await image(3, 1), pose(0), 1)
  } finally {
    await t.dispose()
    applyTheme(previous)
  }
})

for (const style of ["cat", "puppy", "snowman"] as const) test(`the ${style} walks on the input edge, shrinks during chat and yields to controls`, async () => {
  const previous = currentTheme()
  const clock = new ManualClock()
  const t = await createTestRenderer({ width: 88, height: 32, clock })
  try {
    const preset = themePresets("dark").find(p => p.appearance.iconStyle === style)!
    applyTheme(loadTheme(userTheme("", preset)))
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const sessions = new Conversations()
    const chat = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), () => {})
    chat.visible = true
    chat.appearance = appearance(plain)
    t.renderer.root.add(chat)
    const pick = sessions[`${style}Motion`]
    const walk = style === "snowman" ? "slide" : "walk"
    for (let i = 0; i < 25 && pick(sessions.active) !== walk; i++) {
      sessions.start("claude", undefined, true)
    }
    const first = sessions.active
    const render = async () => {
      await t.renderOnce()
      await t.renderOnce()
    }
    const pet = () => chat.getChildren().find((child): child is ImageRenderable =>
      child instanceof ImageRenderable && !!child.source &&
      ((child.width === 10 && child.height === 3) || (child.width === 8 && child.height === 2)))
    const onRim = (height: number) => {
      const art = pet()!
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
      clock.setTime(i * 1000 / mascotFps)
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
    expect(chat.animationFps).toBe(mascotFps)
    const pixels = () => Buffer.from((pet()!.source as NativeImage).raw("rgba8").data)
    const saved = pixels()
    chat.popup = { left: chat.x, top: chat.anchor("chat").y - 1, width: chat.width, height: 2 }
    await render()
    expect(pet()).toBeUndefined()
    expect(chat.animationFps).toBeUndefined()
    clock.setTime(5000)
    await render()
    expect(pet()).toBeUndefined()
    chat.popup = undefined
    first.input.set("queue next")
    await render()
    expect(pet()).toBeUndefined()
    first.input.set("")
    first.question = { question: "Continue?", options: ["Yes", "No"] }
    await render()
    expect(pet()).toBeUndefined()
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
    expect(pet()).toBeUndefined()
    expect(chat.animationFps).toBeUndefined()
  } finally {
    await t.dispose()
    applyTheme(previous)
  }
})
