import { createTestRenderer, ManualClock, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { ChatWorkspace, Conversations } from "../src/agent-workspace"
import { appearance } from "../src/chat-appearance"
import { loadTheme, userTheme } from "../src/color-theme"
import { mascotFps } from "../src/pixel-mascot"
import { iconSet } from "../src/panels"
import { applyTheme, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"
import { landscape, snowFps, winterArt } from "../src/winter-scene"
import { parseAppearance } from "../src/workspace-layout"

const original = currentTheme()
let active: TestRendererSetup | undefined
afterEach(async () => {
  await active?.dispose()
  active = undefined
  applyTheme(original)
})

const flake = /[\u2801-\u28ff❅❆]/

async function setup(mode: "light" | "dark" = "dark", size = { width: 120, height: 40 }) {
  const clock = new ManualClock()
  const ui = active = await createTestRenderer({ ...size, clock })
  applyTheme(loadTheme(userTheme("", themePresets(mode).find(p => p.appearance.showSnow)!)))
  const sessions = new Conversations()
  const chat = new ChatWorkspace(ui.renderer, sessions, iconSet(undefined), () => {})
  chat.visible = true
  ui.renderer.root.add(chat)
  const render = async (options = {}) => {
    chat.appearance = appearance(options)
    await ui.renderOnce()
    await ui.renderOnce()
    return ui.captureCharFrame()
  }
  return { ui, clock, chat, sessions, render }
}

test("every row of a winter sprite has the same width", () => {
  for (const art of winterArt) for (const line of art) expect(line).toHaveLength(art[0]!.length)
})

test("snow covers the ground at every size and trees never reach behind the chat", () => {
  for (const width of [4, 17, 60, 113, 240]) for (const height of [1, 5, 18, 33, 60]) {
    const area = { x: 7, y: 3, width, height }
    for (const below of [0, 2, 9, 30]) {
      const hole = { x: 7 + Math.floor(width / 4), y: 3, width: Math.ceil(width / 2), height: Math.max(0, height - below) }
      const dots = landscape(area, hole)
      const rows = dots.length / width / 2
      expect(Object.keys(dots)).toHaveLength(dots.length)
      expect(rows).toBe(Math.min(11, Math.floor(height / 2)))
      let covered = 0
      let bare = 0
      dots.forEach((dot, i) => {
        const x = area.x + i % width
        const y = area.y + height - rows + Math.floor(i / width / 2)
        const behind = x >= hole.x && x < hole.x + hole.width && y < hole.y + hole.height
        if (behind && dot !== " ") covered++
        if (!behind && dot === " " && i >= dots.length - width) bare++
      })
      expect([covered, bare]).toEqual([0, 0])
    }
  }
})

for (const mode of ["light", "dark"] as const) {
  test(`${mode} Christmas snow falls around an empty chat over a row of trees`, async () => {
    const { ui, clock, chat, render } = await setup(mode)
    const first = await render()
    expect(first).toContain("What would you like")
    expect(first).toMatch(flake)
    expect(first).toContain("▀")
    expect(chat.animationFps).toBe(mascotFps)
    clock.setTime(2000)
    await ui.renderOnce()
    const next = ui.captureCharFrame()
    expect(next).toMatch(flake)
    expect(next).not.toBe(first)
  })
}

test("no flake falls inside the conversation, and the margins keep the snow", async () => {
  const { ui, clock, chat, sessions, render } = await setup()
  sessions.active.begin(1, "hello", null, 0)
  await render()
  const { x, y, width } = chat.anchor("chat")
  // The input field and the controls under it. Snow may fall below them.
  const end = y + 5
  let outside = 0
  for (let second = 1; second <= 20; second++) {
    clock.setTime(second * 1000)
    await ui.renderOnce()
    const frame = ui.captureCharFrame()
    expect(frame).toContain("hello")
    frame.split("\n").forEach((line, row) => {
      if (row < end) expect(line.slice(x, x + width)).not.toMatch(flake)
      if (flake.test(line)) outside++
    })
  }
  expect(outside).toBeGreaterThan(0)
})

test("the snow and the trees can be turned off separately", async () => {
  const { chat, render } = await setup()
  expect(parseAppearance({ showSnow: "true", showWinterScene: 1 })).toEqual({})
  expect(appearance().showSnow).toBe(true)
  // The snowman moves on its own.
  const animateMascot = false
  const still = await render({ animateMascot, showSnow: false })
  expect(still).not.toMatch(flake)
  expect(still).toContain("▀")
  expect(chat.animationFps).toBeUndefined()
  const sky = await render({ animateMascot, showWinterScene: false })
  expect(sky).toMatch(flake)
  expect(chat.animationFps).toBe(snowFps)
  expect(await render({ showSnow: false, showWinterScene: false })).not.toMatch(flake)
  applyTheme({ ...currentTheme(), type: "hc" })
  expect(await render()).not.toMatch(flake)
  expect(chat.animationFps).toBeUndefined()
})

test("other themes have no winter backdrop", async () => {
  const { chat, render } = await setup()
  applyTheme(original)
  expect(await render({ animateMascot: false })).not.toMatch(flake)
  expect(chat.animationFps).toBeUndefined()
})

test("a very small window still draws", async () => {
  const { ui, render } = await setup("dark", { width: 20, height: 8 })
  await render()
  for (const [width, height] of [[4, 1], [6, 3], [30, 12]] as const) {
    ui.resize(width, height)
    await render()
  }
})
