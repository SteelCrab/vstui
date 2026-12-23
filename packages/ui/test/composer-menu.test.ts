import { BoxRenderable, ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { afterEach, expect, test } from "bun:test"
import { loadTheme, userTheme } from "../src/color-theme"
import { Chat } from "../src/agent-workspace"
import { ComposerMenu } from "../src/composer-menu"
import { contextDetails } from "../src/context-gauge"
import type { KeyInput } from "../src/keymap"
import type { PickerItem } from "../src/picker"
import { applyTheme, color, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"

const key = (name: string): KeyInput => ({ name, ctrl: false, option: false, meta: false, shift: false, sequence: "" })
const item = (label: string, detail = ""): PickerItem => ({ id: label, label, detail, labelMatches: [] })
const attachments = [item("Choose File"), item("File Path"), item("Choose Image"), item("Paste Image"), item("Remove note.md")]
let t: TestRendererSetup | undefined
const originalTheme = currentTheme()

afterEach(async () => {
  await t?.dispose()
  t = undefined
  applyTheme(originalTheme)
})

async function setup(images = false) {
  const screen = await createTestRenderer({ width: 100, height: 34 })
  t = screen
  if (images) setRendererCapabilities(screen.renderer, { kitty_graphics: true })
  const events: (string | number)[] = []
  const overlay = new BoxRenderable(screen.renderer, { width: "100%", height: "100%" })
  overlay.onMouseDown = () => { events.push("outside") }
  const menu = new ComposerMenu(screen.renderer, images, run => { void run() }, () => events.push("cancel"))
  overlay.add(menu)
  screen.renderer.root.add(overlay)
  const open = (rows = attachments, title = "Attachments") => menu.open(title, rows, async i => { events.push(i) })
  async function render(x = 16, y = 25, cols = 100, lines = 34) {
    const rect = menu.place({ x, y, width: 4 }, cols, lines)
    await screen.renderOnce()
    if (images) await screen.renderOnce()
    return { ...rect, frame: screen.captureCharFrame().split("\n") }
  }
  const image = () => {
    const view = menu.getChildren().find(child => child instanceof ImageRenderable)
    return view instanceof ImageRenderable ? view.source as NativeImage | undefined : undefined
  }
  return { screen, menu, events, open, render, image }
}

test("a live context gauge reports only the size of the current context, never an inferred model limit", async () => {
  const { menu, events, render, screen } = await setup()
  const chat = new Chat(1, "codex")
  chat.begin(4, "hello", null, 0)
  menu.openContext(chat)
  const initial = await render()
  expect(initial.height).toBe(3)
  expect(initial.frame[initial.top]).toContain("Context Usage")
  expect(initial.frame[initial.top + 1]).toContain("Not reported by CLI")
  chat.apply(4, { type: "usage", used: 51200, limit: 204800, turnOnly: false })
  const active = await render()
  expect(active.frame[active.top]).toContain("25%")
  expect(active.frame[active.top + 1]).toContain("51,200 of 204,800 tokens")
  expect(active.frame.join("")).not.toMatch(/Include Active File|Restored Messages|Preview Context/)
  await screen.mockMouse.click(active.left + 5, active.top + 1)
  expect(events).toEqual([])
  chat.apply(4, { type: "usage", used: 11000, limit: 204800, turnOnly: true })
  const turn = await render()
  expect(turn.frame[turn.top]).toContain("Model limit")
  expect(turn.frame[turn.top]).not.toContain("%")
  expect(turn.frame[turn.top + 1]).toContain("204,800 tokens")
  expect(turn.frame.join("")).not.toMatch(/11,000|Last request total/)
  menu.key(key("down"))
  menu.key(key("enter"))
  expect(events).toEqual(["cancel"])
  expect(menu.visible).toBe(false)
})

test("the context header refreshes its cached ring when a new CLI measurement arrives", async () => {
  const { menu, render, image, events, screen } = await setup(true)
  const chat = new Chat(1, "codex")
  menu.openContext(chat, 272000)
  const box = await render()
  const empty = image()
  expect(empty).toBeDefined()
  chat.contextUsage = { used: 5000, limit: 20000 }
  await render()
  const active = image()
  expect(active).toBeDefined()
  expect(active).not.toBe(empty)
  await render()
  expect(image()).toBe(active)
  await screen.mockMouse.click(box.left + 8, box.top + 2)
  expect(events).toEqual([])
  menu.key(key("escape"))
  expect(events).toEqual(["cancel"])
})

test("a Codex catalog window is only a model limit and is never mixed with real or cumulative token counts", async () => {
  const total = { used: 987654, turnOnly: true }
  expect(contextDetails(total).tokens).toBe("Not reported by CLI")
  expect(contextDetails(total, 272000)).toMatchObject({ label: "Model limit", tokens: "272,000 tokens", percent: "" })
  expect(contextDetails({ used: 500 }, 272000)).toMatchObject({ tokens: "500 tokens", percent: "" })
  expect(contextDetails({ used: 500, limit: 2000 }, 272000)).toMatchObject({ tokens: "500 of 2,000 tokens", percent: "25%" })
  const { menu, open, render, events } = await setup()
  open()
  await render()
  menu.openContext({ contextUsage: total }, 272000)
  const box = await render(4, 1, 32, 3)
  expect(box.height).toBe(1)
  expect(box.frame[box.top]).toContain("272,000 tokens")
  menu.key(key("enter"))
  expect(events).toEqual(["cancel"])
})

test("a model limit that the CLI tells late reaches only the card that is open for its chat", async () => {
  const { menu, open, render } = await setup()
  const chat = new Chat(1, "codex")
  menu.openContext(chat)
  const waiting = await render()
  expect(waiting.frame[waiting.top + 1]).toContain("Not reported by CLI")
  menu.updateContext(new Chat(2, "codex"), 128000)
  expect((await render()).frame.join("")).not.toContain("128,000")
  menu.updateContext(chat, 272000)
  const known = await render()
  expect(known.frame[known.top]).toContain("Model limit")
  expect(known.frame[known.top + 1]).toContain("272,000 tokens")
  open()
  menu.updateContext(chat, 128000)
  const files = (await render()).frame.join("")
  expect(files).toContain("Choose File")
  expect(files).not.toContain("128,000")
})

test("zero and unknown context sizes, missing limits and rounding at the boundaries are distinct", () => {
  expect(contextDetails({ used: -1, limit: 5000 }).tokens).toBe("Not reported by CLI")
  expect(contextDetails({ used: 450 })).toMatchObject({ tokens: "450 tokens", percent: "" })
  expect(contextDetails({ used: 30, limit: 0 }).percent).toBe("")
  expect(contextDetails({ used: 0, limit: 5000 }).percent).toBe("0%")
  expect(contextDetails({ used: 1, limit: 5000 }).percent).toBe("<1%")
  expect(contextDetails({ used: 4999, limit: 5000 }).percent).toBe(">99%")
  expect(contextDetails({ used: 5000, limit: 5000 }).percent).toBe("100%")
})

test("the attachment list anchors above the composer and both cells of each row are clickable", async () => {
  const { open, menu, events, render, screen } = await setup()
  open()
  const box = await render()
  expect(box.top + box.height).toBe(25)
  expect(box.left).toBe(16)
  expect(box.width).toBe(30)
  expect(box.frame[box.top]).toContain("Attachments")
  expect(box.frame[box.top + 2]).toContain("Choose File")
  await screen.mockMouse.click(box.left + 10, box.top)
  expect(events).toEqual([])
  await screen.mockMouse.click(box.left + 11, box.top + 7)
  expect(events).toEqual([2])
  expect(menu.visible).toBe(false)
  menu.key(key("return"))
  expect(events).toEqual([2])
})

test("a checked approval is initially selected, navigation wraps and Escape only cancels", async () => {
  const { open, menu, events, render } = await setup()
  const modes = [item("Default"), item("Ask for Approval"), item("Approve for Me", "✓"), item("Full Access")]
  open(modes, "Approval")
  const box = await render(96)
  expect(box.left + box.width).toBe(100)
  expect(box.frame[box.top + 6]).toContain("✓")
  menu.key(key("enter"))
  expect(events).toEqual([2])
  open(modes, "Approval")
  menu.key(key("down"))
  menu.key(key("down"))
  menu.key(key("enter"))
  expect(events).toEqual([2, 0])
  open()
  menu.key(key("up"))
  menu.key(key("escape"))
  menu.key(key("enter"))
  expect(events).toEqual([2, 0, "cancel"])
})

test("the wheel and keyboard reach later items, even after a narrow resize", async () => {
  const { open, menu, events, render, screen } = await setup()
  open(Array.from({ length: 18 }, (_, i) => item("File " + i)))
  const first = await render(5, 12)
  await screen.mockMouse.scroll(first.left + 2, first.top + 3, "down")
  const scrolled = await render(5, 12)
  expect(scrolled.frame[scrolled.top + 2]).toContain("File 1")
  await screen.mockMouse.click(first.left + 2, first.top + 2)
  expect(events).toEqual([1])
  open(Array.from({ length: 18 }, (_, i) => item("File " + i)))
  menu.key(key("end"))
  const tiny = await render(10, 1, 14, 7)
  expect(tiny.top).toBe(2)
  expect(tiny.width).toBe(14)
  expect(tiny.height).toBe(5)
  expect(tiny.frame[6]).toContain("File 17")
  menu.key(key("return"))
  expect(events).toEqual([1, 17])
})

test("Kitty paints a compact cached card, updates hover, and falls back to cells in a small terminal", async () => {
  const { open, events, render, image, screen } = await setup(true)
  open([item("Choose File", "Enabled · " + "project".repeat(12)), item("Choose Image"), item("Paste Image")], "Attachments")
  const box = await render()
  expect(box.width).toBe(46)
  expect(box.height).toBe(8)
  const original = image()
  if (!original) throw new Error("Missing composer menu image")
  expect(original.raw("rgba8").width).toBe(46 * 18)
  await render()
  expect(image()).toBe(original)
  await screen.mockMouse.moveTo(box.left + 8, box.top + 5)
  await render()
  expect(image()).not.toBe(original)
  await screen.mockMouse.click(box.left + 9, box.top + 5)
  expect(events).toEqual([1])
  expect(image()).toBeUndefined()
  open()
  await render()
  expect(image()).toBeDefined()
  const narrow = await render(2, 9, 18, 14)
  expect(image()).toBeUndefined()
  expect(narrow.frame[narrow.top + 1]).toContain("Choose File")
})

for (const mode of ["light", "dark"] as const) {
  test(mode + " Liquid Glass uses the chat color in all four rounded corners, including after recoloring", async () => {
    const preset = themePresets(mode).find(p => p.colors["vstui.glass"])!
    const sheet = loadTheme(userTheme("", preset))
    applyTheme(sheet)
    const { open, render, image } = await setup(true)
    open()
    for (const background of [preset.colors["vstui.chat.background"], "#e4dbff"]) {
      applyTheme({ ...sheet, workspace: { ...sheet.workspace, "chat.background": background } })
      await render()
      const raw = image()!.raw("rgba8")
      for (const x of [0, raw.width - 1]) for (const y of [0, raw.height - 1]) {
        const offset = (y * raw.width + x) * 4
        expect([...raw.data.slice(offset, offset + 4)]).toEqual(color(background).toInts())
      }
      expect(raw.data.every((byte, i) => i % 4 !== 3 || byte === 255)).toBe(true)
    }
  })

  test(mode + " dropdown separates its surface from chat with a thin themed border", async () => {
    const preset = themePresets(mode)[0]!
    applyTheme(loadTheme(userTheme("", preset)))
    const { open, render, image } = await setup(true)
    open()
    await render()
    const raw = image()!.raw("rgba8")
    const pixel = (x: number, y: number) => {
      const start = (y * raw.width + x) * 4
      return Array.from(raw.data.slice(start, start + 4))
    }
    const surface = pixel(20, 28)
    expect(surface).toEqual(color(preset.colors["vstui.sidebar.background"]).toInts())
    expect(surface).not.toEqual(color(preset.colors["vstui.chat.background"]).toInts())
    expect(pixel(5, 80)).toEqual(color(preset.colors["vstui.border"]).toInts())
    expect(pixel(7, 80)).toEqual(surface)
  })
}

test("an empty menu has no action or stale graphic", async () => {
  const { open, menu, events, render, image } = await setup(true)
  open()
  await render()
  expect(image()).toBeDefined()
  open([])
  menu.key(key("enter"))
  expect(events).toEqual(["cancel"])
  expect(menu.visible).toBe(false)
  expect(image()).toBeUndefined()
})
