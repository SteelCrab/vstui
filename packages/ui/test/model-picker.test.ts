import { BoxRenderable, ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import type { AgentOptions } from "@vstui/protocol"
import { afterEach, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadTheme, userTheme } from "../src/color-theme"
import type { KeyInput } from "../src/keymap"
import { ModelPicker } from "../src/model-picker"
import { applyTheme, color, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"
import { tempDir } from "./temp"

const original = currentTheme()
let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
  applyTheme(original)
})

const key = (name: string, shift = false): KeyInput => ({
  name, sequence: name.length === 1 ? name : "", ctrl: false, meta: false, option: false, shift,
})

async function setup(images = false) {
  const t = await createTestRenderer({ width: 100, height: 32 })
  screen = t
  if (images) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  const events: { provider: string; options: AgentOptions; custom: boolean }[] = []
  const overlay = new BoxRenderable(t.renderer, { width: "100%", height: "100%" })
  let outside = 0
  let cancelled = 0
  overlay.onMouseDown = () => { outside++ }
  t.renderer.root.add(overlay)
  const picker = new ModelPicker(t.renderer, images, (provider, options, custom) => {
    events.push({ provider, options, custom })
  }, () => { cancelled++ })
  overlay.add(picker)
  const home = tempDir("vstui-model-picker-")
  const cache = join(home, "models_cache.json")
  writeFileSync(cache, JSON.stringify({ models: [
    { slug: "test-model", visibility: "list", supported_reasoning_levels: ["low", "high"], service_tiers: ["fast"] },
    ...Array.from({ length: 9 }, (_, i) => ({ slug: "cache-" + i, visibility: "list" })),
  ] }))
  const open = (provider = "claude", current: AgentOptions = {}, directory: string | null = home) => {
    picker.open(["claude", "codex", "custom"], provider, current, directory)
    return picker.place({ x: 56, y: 24, width: 18 }, 100, 32)
  }
  const render = async () => {
    await t.renderOnce()
    if (images) await t.renderOnce()
    return t.captureCharFrame()
  }
  const card = () => (picker.getChildren().find(child => child instanceof ImageRenderable) as ImageRenderable | undefined)?.source as NativeImage | undefined
  return { t, picker, events, open, render, card, cache, outside: () => outside, cancelled: () => cancelled }
}

test("the model card aligns above the anchor, flips below near the top and stays inside a tiny split", async () => {
  const { picker, open } = await setup()
  expect(open()).toEqual({ left: 26, top: 8, width: 48, height: 16 })
  expect(picker.place({ x: 2, y: 1, width: 4 }, 58, 30)).toEqual({ left: 0, top: 2, width: 48, height: 16 })
  for (const [cols, rows] of [[80, 14], [36, 8], [14, 5], [2, 2], [1, 1]] as const) {
    for (const y of [0, Math.floor(rows / 2), rows - 1]) {
      const box = picker.place({ x: cols - 1, y, width: 20 }, cols, rows)
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.left + box.width).toBeLessThanOrEqual(cols)
      expect(box.top + box.height).toBeLessThanOrEqual(rows)
    }
  }
})

test("the first row is a real model and an unset model stays unset until explicitly selected", async () => {
  const { t, picker, open, render, events } = await setup()
  const options: AgentOptions = { approval: "ask" }
  const { left, top } = open("claude", options)
  const frame = await render()
  expect(frame.split("\n")[top + 2]).toContain("Claude Opus 5.6")
  expect(frame).not.toContain("Default")
  picker.key(key("enter"))
  expect(events).toHaveLength(0)
  picker.key(key("down"))
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ approval: "ask", model: "claude-opus-5-6" })
  expect(options).toEqual({ approval: "ask" })
  open("codex", options)
  const codex = await render()
  expect(codex.split("\n")[top + 2]).toContain("test-model")
  expect(codex).not.toContain("Default")
  await t.mockMouse.click(left + 14, top + 2)
  expect(events[1]?.options).toEqual({ approval: "ask", model: "test-model" })
})

test("the installed Claude version annotates newer releases without changing the selected model", async () => {
  const { picker, events, render, open } = await setup()
  open()
  picker.open(["claude", "codex"], "claude", {}, null, async () => ({ version: "2.1.352" }))
  await Promise.resolve()
  const frame = await render()
  expect(frame).toContain("CLI 2.1.352")
  expect(frame.match(/CLI ≥2\.1\.354/g)).toHaveLength(2)
  picker.key(key("enter"))
  expect(events).toBeEmpty()
  picker.open(["claude", "codex"], "claude", {}, null, async () => ({ version: "2.1.354" }))
  await Promise.resolve()
  expect(await render()).not.toContain("≥")
  picker.paste("sonnet 5.6")
  const match = await render()
  expect(match).toContain("Claude Sonnet 5.6")
  expect(match).toContain("Default · Medium")
  expect(match).not.toContain("Claude Sonnet 5.5")
  picker.key(key("space", true))
  picker.key(key("right", true))
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: "claude-sonnet-5-6", effort: "low" })
})

test("a version probe runs only on viewing Claude and a late result cannot replace the next opening", async () => {
  const { picker, open, render } = await setup()
  open()
  const stale = Promise.withResolvers<{ version: string }>()
  let reads = 0
  picker.open(["codex", "claude"], "codex", {}, null, async provider => {
    if (provider === "codex") return {}
    reads++
    return stale.promise
  })
  expect(reads).toBe(0)
  picker.key(key("tab"))
  picker.key(key("down"))
  expect(reads).toBe(1)
  picker.key(key("escape"))
  picker.open(["claude"], "claude", {}, null, async () => ({ version: "2.1.354" }))
  stale.resolve({ version: "2.1.352" })
  await stale.promise
  const frame = await render()
  expect(frame).toContain("CLI 2.1.354")
  expect(frame).not.toContain("CLI 2.1.352")
})

test("switching Codex profiles shows only that profile's models and a manual ID when offline", async () => {
  const { picker, open, render, events } = await setup()
  const home = tempDir("vstui-second-model-profile-")
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
    { slug: "hidden-model", visibility: "hide" }, { slug: "second-profile", visibility: "list" },
  ] }))
  open("codex", {}, home)
  const frame = await render()
  expect(frame).toContain("second-profile")
  expect(frame).not.toContain("hidden-model")
  expect(frame).not.toContain("test-model")
  picker.key(key("escape"))
  expect(events).toHaveLength(0)
  open("codex", {}, null)
  const remote = await render()
  expect(remote).not.toContain("Default")
  expect(remote).not.toContain("second-profile")
  expect(remote).toContain("Model ID")
  picker.key(key("enter"))
  expect(events).toEqual([{ provider: "codex", options: {}, custom: true }])
})

test("search spans providers, reads the profile cache once and resets approval on switching", async () => {
  const { picker, open, render, cache, events } = await setup()
  open("claude", { model: "opus", approval: "full", confirmed: true, speed: "fast", effort: "max" })
  const frame = await render()
  expect(frame).toContain("Search models and agents")
  expect(frame).toContain("Claude Opus")
  expect(frame).toContain("Maximum")
  writeFileSync(cache, '{"models":[]}')
  picker.paste("Codex TEST-")
  const matches = await render()
  expect(matches).toContain("test-model")
  expect(matches).not.toContain("Claude Opus")
  picker.key(key("right", true))
  picker.key(key("space", true))
  picker.key(key("enter"))
  expect(events).toEqual([{ provider: "codex", options: { model: "test-model", effort: "low", speed: "fast" }, custom: false }])
  expect(picker.visible).toBe(false)
  picker.key(key("enter"))
  expect(events).toHaveLength(1)
})

test("model defaults stay implicit, extended Codex efforts are selectable and switching models clears them", async () => {
  const { picker, open, cache, render, events } = await setup()
  const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
  writeFileSync(cache, JSON.stringify({ models: [
    { slug: "astra", visibility: "list", default_reasoning_level: "medium", supported_reasoning_levels: levels, service_tiers: ["priority"] },
    { slug: "luna", visibility: "list", default_reasoning_level: "low", supported_reasoning_levels: levels.slice(0, 5) },
  ] }))
  open("codex", { model: "astra" })
  expect(await render()).toContain("Default · Medium")
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: "astra" })
  open("codex", { model: "astra", effort: "max" })
  picker.key(key("right"))
  expect(await render()).toContain("Ultra can delegate tasks.")
  picker.key(key("right"))
  expect(await render()).toContain("Persistent can use more tokens.")
  picker.key(key("space"))
  picker.key(key("enter"))
  expect(events[1]?.options).toEqual({ model: "astra", effort: "persistent", speed: "fast" })
  open("codex", events[1]!.options)
  picker.key(key("down"))
  const frame = await render()
  expect(frame).toContain("Default · Low")
  expect(frame).not.toContain("∞")
  picker.key(key("enter"))
  expect(events[2]?.options).toEqual({ model: "luna" })
})

test("an extended slider stops at Ultra and the infinity button toggles Persistent separately", async () => {
  const { picker, open, cache, render, events, t } = await setup(true)
  writeFileSync(cache, JSON.stringify({ models: [
    { slug: "astra", visibility: "list", default_reasoning_level: "medium", service_tiers: ["priority"],
      supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] },
  ] }))
  const { left, top, height } = open("codex", { model: "astra" })
  const y = top + height - 1
  await render()
  await t.mockMouse.drag(left + 12, y, left + 38, y)
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: "astra", effort: "ultra" })
  open("codex", { model: "astra" })
  await render()
  await t.mockMouse.click(left + 31, y)
  picker.key(key("enter"))
  expect(events[1]?.options).toEqual({ model: "astra", effort: "persistent" })
  open("codex", events[1]!.options)
  await render()
  await t.mockMouse.click(left + 31, y)
  picker.key(key("enter"))
  expect(events[2]?.options).toEqual({ model: "astra" })
})

for (const images of [false, true]) {
  test(`Claude offers Ultracode as a button that the slider cannot reach (graphics ${images})`, async () => {
    const { open, render, events, t } = await setup(images)
    const { left, top, height } = open("claude", { model: "opus" })
    const y = top + height - 1
    const frame = await render()
    if (!images) {
      expect(frame).toContain("Maximum")
      expect(frame).toContain("Ultracode")
    }
    await t.mockMouse.drag(left + 12, y, left + 47, y)
    await t.mockMouse.click(left + 45, y)
    expect(events[0]?.options).toEqual({ model: "opus", effort: "max" })
    open("claude", events[0]!.options)
    await render()
    await t.mockMouse.click(left + 36, y - 2)
    if (!images) expect(await render()).toContain("Ultracode can use many more tokens.")
    expect(events).toHaveLength(1)
    await t.mockMouse.click(left + 45, y)
    expect(events[1]?.options).toEqual({ model: "opus", effort: "ultracode" })
  })
}

for (const [version, offered] of [["2.1.202", false], ["2.1.203", true]] as const) {
  test(`Ultracode follows the installed Claude Code version (${version})`, async () => {
    const { picker, render, events } = await setup()
    picker.open(["claude"], "claude", { model: "opus", effort: "ultracode" }, null, async () => ({ version }))
    picker.place({ x: 56, y: 24, width: 18 }, 100, 32)
    await Bun.sleep(0)
    expect((await render()).includes("Ultracode")).toBe(offered)
    picker.key(key("enter"))
    expect(events[0]?.options).toEqual(offered ? { model: "opus", effort: "ultracode" } : { model: "opus" })
  })
}

function codexCatalog(cache: string) {
  const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
  const model = (slug: string, count: number) => ({
    slug, visibility: "list", default_reasoning_level: "medium", service_tiers: [{ id: "priority" }],
    supported_reasoning_levels: levels.slice(0, count).map(effort => ({ effort })),
  })
  writeFileSync(cache, JSON.stringify({ models: [
    model("gpt-6.3-astra", 7), model("gpt-6.2-astra", 6), model("gpt-6-luna", 5),
  ] }))
}

for (const images of [false, true]) {
  test(`Codex extended mode buttons apply to the selected model or offer compatible models (graphics ${images})`, async () => {
    const { picker, open, cache, render, events, t } = await setup(images)
    codexCatalog(cache)
    const current = { model: "gpt-6.2-astra", effort: "xhigh", approval: "ask", speed: "fast" } as const
    const { left, top, height } = open("codex", current)
    const buttons = top + height - 3
    const apply = () => t.mockMouse.click(left + 45, top + height - 1)
    const initial = await render()
    if (!images) {
      expect(initial).toContain("Persistent ›")
      expect(initial).not.toContain("Default · Medium")
    }
    await t.mockMouse.click(left + 7, buttons)
    const max = await render()
    if (!images) expect(max.split("\n")[top + 4]).toContain("Maximum")
    expect(events).toBeEmpty()
    await apply()
    expect(events[0]?.options).toEqual({ ...current, effort: "max" })
    open("codex", events[0]!.options)
    await render()
    await t.mockMouse.click(left + 23, buttons)
    await apply()
    expect(events[1]?.options).toEqual({ ...current, effort: "ultra" })
    open("codex", events[1]!.options)
    await render()
    await t.mockMouse.click(left + 40, buttons)
    const compatible = await render()
    if (!images) {
      expect(compatible).toContain("gpt-6.3-astra")
      expect(compatible).not.toContain("gpt-6.2-astra")
      expect(compatible).not.toContain("gpt-6-luna")
    }
    picker.key(key("enter"))
    expect(events).toHaveLength(2)
    await t.mockMouse.click(left + 13, top + 2)
    expect(events[2]?.options).toEqual({ model: "gpt-6.3-astra", effort: "persistent", approval: "ask" })
  })
}

test("Codex without a selected model shows compatible choices first and a search allows effort changes at the end", async () => {
  const { picker, open, cache, render, events, t } = await setup()
  codexCatalog(cache)
  const { left, top, height } = open("codex")
  await render()
  await t.mockMouse.click(left + 21, top + height - 4)
  const compatible = await render()
  expect(compatible).toContain("gpt-6.3-astra")
  expect(compatible).toContain("gpt-6.2-astra")
  expect(compatible).not.toContain("gpt-6-luna")
  picker.key(key("enter"))
  expect(events).toBeEmpty()
  picker.key(key("down"))
  picker.key(key("down"))
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: "gpt-6.2-astra", effort: "ultra" })
  open("codex", { model: "gpt-6.2-astra", effort: "xhigh" })
  picker.paste("6.2")
  picker.key(key("left"))
  picker.key(key("right"))
  expect(await render()).toContain("Very High")
  picker.key(key("right"))
  picker.key(key("right"))
  picker.key(key("enter"))
  expect(events[1]?.options).toEqual({ model: "gpt-6.2-astra", effort: "ultra" })
})

test("manual IDs are a separate choice, no results cannot commit, and Escape discards pending changes", async () => {
  const { picker, open, events, cancelled, render } = await setup()
  open("codex", { model: "custom-name", approval: "auto", confirmed: true }, null)
  const frame = await render()
  expect(frame).toContain("custom-name")
  expect(frame).not.toContain("test-model")
  picker.paste("missing")
  expect(await render()).toContain("No results")
  picker.key(key("enter"))
  expect(events).toEqual([])
  picker.key(key("escape"))
  expect(cancelled()).toBe(1)
  open("claude", { approval: "ask", confirmed: true })
  picker.key(key("end"))
  picker.key(key("return"))
  expect(events).toEqual([{ provider: "claude", options: { approval: "ask" }, custom: true }])
  open()
  picker.key(key("tab", true))
  picker.key(key("enter"))
  expect(events[1]).toEqual({ provider: "custom", options: {}, custom: false })
  open("claude", { model: "opus" })
  picker.key(key("space"))
  expect(await render()).toContain("Fast mode may cost more.")
  picker.key(key("escape"))
  expect(events).toHaveLength(2)
  expect(cancelled()).toBe(2)
})

test("clicking a provider, scrolling through its cache and choosing a row never clicks the backdrop", async () => {
  const { picker, open, events, outside, render, t } = await setup()
  const { left, top } = open("claude", { model: "opus", speed: "fast", approval: "full" })
  await render()
  await t.mockMouse.click(left + 2, top + 4)
  expect(await render()).toContain("test-model")
  for (let i = 0; i < 7; i++) await t.mockMouse.scroll(left + 14, top + 4, "down")
  const frame = await render()
  const y = frame.split("\n").findIndex(line => line.includes("cache-5"))
  expect(y).toBeGreaterThan(top)
  await t.mockMouse.click(left + 14, y)
  expect(outside()).toBe(0)
  expect(events).toEqual([{ provider: "codex", options: { model: "cache-5" }, custom: false }])
  expect(picker.visible).toBe(false)
})

test("unsupported speed and effort never follow a model change within the same provider", async () => {
  const { picker, open, events, render } = await setup()
  open("codex", { model: "test-model", speed: "fast", effort: "high", approval: "ask", confirmed: true })
  picker.key(key("down"))
  picker.key(key("right"))
  picker.key(key("space"))
  expect(await render()).not.toContain("Fast")
  picker.key(key("enter"))
  expect(events).toEqual([{ provider: "codex", options: { model: "cache-0", approval: "ask" }, custom: false }])
})

for (const mode of ["light", "dark"] as const) {
  test(mode + " graphic card reuses the bitmap and applies slider and Fast changes from the footer", async () => {
    const preset = themePresets(mode)[1]!
    applyTheme(loadTheme(userTheme("", preset)))
    const { t, open, card, events, render, outside } = await setup(true)
    const initial: AgentOptions = { model: "opus", effort: "low", approval: "auto", confirmed: true }
    const { left, top, width, height } = open("claude", initial)
    await render()
    const first = card()!
    const raw = first.raw("rgba8")
    expect(raw.width).toBe(width * 18)
    expect(raw.height).toBe(height * 36)
    expect(Array.from(raw.data.slice(0, 4))).toEqual(color(preset.colors["vstui.chat.background"]).toInts())
    await render()
    expect(card()).toBe(first)
    const y = top + height - 1
    await t.mockMouse.click(left + 32, y)
    await render()
    const changed = card()
    expect(changed).not.toBe(first)
    await t.mockMouse.click(left + 37, y)
    await render()
    expect(card()).not.toBe(changed)
    expect(events).toEqual([])
    await t.mockMouse.click(left + width - 3, y)
    expect(events).toEqual([{ provider: "claude", options: { model: "opus", effort: "max", speed: "fast", approval: "auto" }, custom: false }])
    expect(initial.effort).toBe("low")
    expect(outside()).toBe(0)
    open("claude", { model: "opus", speed: "fast" })
    setRendererCapabilities(t.renderer, { kitty_graphics: false })
    const alias = (await render()).split("\n").findIndex(line => line.includes("Claude Opus · CLI"))
    expect(alias).toBeGreaterThan(top)
    expect(card()).toBeUndefined()
    await t.mockMouse.click(left + 38, y)
    await t.mockMouse.click(left + 16, alias)
    expect(events[1]).toEqual({ provider: "claude", options: { model: "opus", speed: "standard" }, custom: false })
  })
}

test("a live catalog preserves the search and edited effort, and never selects a replacement automatically", async () => {
  const { picker, open, render, events } = await setup()
  open()
  const model = { id: "claude-opus-5-6", label: "Claude Opus 5.6", efforts: ["low" as const], fast: false }
  const next = { ...model, id: "claude-opus-8-1", label: "Claude Opus 8.1" }
  const show = (models: typeof model[]) => picker.open(["claude"], "claude", {}, null, async () => ({ version: "3.0.0", models }))
  show([next, model])
  picker.paste("opus")
  picker.key(key("right", true))
  await Promise.resolve()
  expect(await render()).toContain("Claude Opus 8.1")
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: model.id, effort: "low" })
  show([next])
  picker.paste("opus")
  await Promise.resolve()
  picker.key(key("enter"))
  expect(events).toHaveLength(1)
  picker.key(key("down"))
  picker.key(key("enter"))
  expect(events[1]?.options).toEqual({ model: next.id })
})

test("a new provider version and its models replace offline rows only for the current opening", async () => {
  const { picker, open, render, events } = await setup()
  open()
  const queries: string[] = []
  picker.open(["codex", "antigravity", "custom"], "codex", {}, null, async provider => {
    queries.push(provider)
    const id = provider === "codex" ? "future-model" : "gemini-new"
    return { version: provider === "codex" ? "7.2.0" : "3.0.1", models: [{ id, label: id, efforts: [], fast: false }] }
  })
  await Promise.resolve()
  const frame = await render()
  expect(frame).toContain("CLI 7.2.0")
  expect(frame).toContain("future-model")
  picker.key(key("enter"))
  expect(events).toBeEmpty()
  picker.key(key("tab"))
  await Promise.resolve()
  expect(await render()).toContain("CLI 3.0.1")
  picker.key(key("tab"))
  picker.key(key("tab"))
  expect(queries).toEqual(["codex", "antigravity"])
  picker.paste("future-model")
  picker.key(key("enter"))
  expect(events[0]?.options).toEqual({ model: "future-model" })
})

test("a Claude version search chooses the pin even when the default or selected alias resolves to it", async () => {
  const { picker, open, events, render } = await setup()
  open()
  const models = [
    { id: "", label: "Default · Opus 8.1", efforts: [], fast: false },
    { id: "claude-opus-8-1", label: "Claude Opus 8.1", efforts: [], fast: false },
    { id: "opus", label: "Claude Opus 8.1 · CLI", efforts: [], fast: false },
  ]
  for (const model of [undefined, "opus"]) {
    picker.open(["claude"], "claude", { model }, null, async () => ({ models }))
    await Promise.resolve()
    expect(await render()).toContain("Default · Opus 8.1")
    picker.paste("opus 8.1")
    picker.key(key("enter"))
    expect(events.at(-1)?.options).toEqual({ model: "claude-opus-8-1" })
  }
  picker.open(["claude"], "claude", {}, null, async () => ({ models }))
  await Promise.resolve()
  picker.paste("opus 8.1 cli")
  picker.key(key("enter"))
  expect(events.at(-1)?.options).toEqual({ model: "opus" })
})

for (const images of [false, true]) {
  test("the update header is clickable without changing models " + (images ? "in graphics" : "in text"), async () => {
    const { t, picker, events, render, open } = await setup(images)
    const { left, top } = open()
    const confirmed: string[] = []
    picker.open(["claude", "codex"], "claude", {}, null, async () => ({ version: "1.2.9" }), {
      check: async provider => provider === "claude" ? { installed: "1.2.9", latest: "1.2.10" } : undefined,
      confirm: (provider, release) => { confirmed.push(provider + " " + release.latest) },
    })
    await Promise.resolve()
    await Promise.resolve()
    const frame = await render()
    if (!images) expect(frame).toContain("1.2.9 → 1.2.10")
    picker.key(key("tab"))
    await render()
    picker.key({ ...key("u"), ctrl: true })
    expect(confirmed).toBeEmpty()
    picker.key(key("tab"))
    picker.paste("sonnet")
    await render()
    await t.mockMouse.click(left + 12, top)
    expect(confirmed).toBeEmpty()
    for (let i = 0; i < 6; i++) picker.key(key("backspace"))
    await render()
    await t.mockMouse.click(left + 12, top)
    expect(confirmed).toEqual(["claude 1.2.10"])
    expect(events).toBeEmpty()
    expect(picker.visible).toBe(false)
  })
}

test("a late update cannot overwrite the version in a reopened picker", async () => {
  const { picker, open, render } = await setup()
  open()
  const pending = Promise.withResolvers<{ installed: string; latest: string }>()
  const actions = { check: () => pending.promise, confirm() {} }
  picker.open(["codex"], "codex", {}, null, async () => ({ version: "1.1.0" }), actions)
  await Promise.resolve()
  picker.key(key("escape"))
  picker.open(["codex"], "codex", {}, null, async () => ({ version: "1.2.0" }))
  pending.resolve({ installed: "1.1.0", latest: "1.2.0" })
  await pending.promise
  const frame = await render()
  expect(frame).toContain("CLI 1.2.0")
  expect(frame).not.toContain("Update Now")
})
