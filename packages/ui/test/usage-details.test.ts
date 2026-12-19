import { afterEach, expect, test } from "bun:test"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { UsageDetails } from "../src/usage-details"
import { usageGlyphs } from "../src/usage-icons"

let screen: TestRendererSetup | undefined
afterEach(async () => {
  await screen?.dispose()
  screen = undefined
})

const names = {
  claude: "Claude", openai: "Codex", antigravity: "Antigravity", copilot: "GitHub Copilot",
  grok: "Grok (xAI)", opencode: "OpenCode Go", minimax: "MiniMax", cursor: "Cursor",
  glm: "GLM Coding Plan", deepseek: "DeepSeek API",
}

async function setup(graphics: boolean) {
  const t = await createTestRenderer({ width: 70, height: 26 })
  screen = t
  if (graphics) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  const actions: string[] = []
  const view = new UsageDetails(t.renderer, action => actions.push(action), true)
  t.renderer.root.add(view)
  const image = () => view.getChildren().find(child => child instanceof ImageRenderable)?.source as NativeImage | undefined
  const render = async (columns = 70, rows = 26) => {
    view.place(columns, rows, 1)
    await t.renderOnce()
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, view, actions, render, image }
}

test("usage details identify every built-in provider with its text glyph and leave the system account unbadged", async () => {
  const { view, render, image } = await setup(false)
  for (const id of Object.keys(names) as (keyof typeof names)[]) {
    const name = names[id]
    view.show(name, "System default", undefined, [{ name, percent: 45 }])
    const frame = await render()
    expect(frame).toContain(usageGlyphs[id][0]!.trim() + " " + name + "  System default")
    expect(frame).toContain("45% Used")
    expect(image()).toBeUndefined()
  }
})

test("account initials and quotas follow the selected profile, including aliases and wide initials", async () => {
  const { view, render } = await setup(false)
  const items = [
    { name: "Claude", percent: 38 },
    { name: "Claude", percent: 65, accountId: "work" },
    { name: "Anthropic", percent: 12, accountId: "team" },
    { name: "Codex", percent: 99, accountId: "team" },
  ]
  view.show("Claude", "개발팀", "team", items)
  const selected = await render()
  expect(selected).toContain("✳ Claude  [개] 개발팀")
  expect(selected).toContain("12% Used")
  for (const other of ["38%", "65%", "99%"]) expect(selected).not.toContain(other)
  view.show("Anthropic", "work", "work", items)
  const switched = await render()
  expect(switched).toContain("✳ Claude  [W] work")
  expect(switched).toContain("65% Used")
  expect(switched).not.toContain("개발팀")
  view.show("Claude", "Missing", "missing", items)
  expect(view.visible).toBe(false)
})

test("the graphical header renders each logo, caches it, and only adds a badge for a named profile", async () => {
  const { view, render, image } = await setup(true)
  const logos = new Set<string>()
  function logo() {
    const source = image()
    if (!source) throw new Error("Missing usage header")
    const { width, height, data } = source.raw("rgba8")
    const buffer = Buffer.from(data)
    const rows = []
    for (let y = 0; y < height; y++) rows.push(buffer.subarray(y * width * 4, (y * width + 76) * 4))
    return Buffer.concat(rows).toString("base64")
  }
  for (const name of Object.values(names)) {
    view.show(name, "System default", undefined, [{ name, percent: 25 }])
    expect(await render()).toContain("25% Used")
    logos.add(logo())
  }
  expect(logos.size).toBe(Object.keys(names).length)
  const selected = [{ name: "Codex", accountId: "a", percent: 20 }, { name: "Codex", accountId: "b", percent: 85 }]
  view.show("Codex", "Team", "a", selected)
  expect(await render()).toContain("20% Used")
  const first = image()
  const profile = logo()
  expect(logos.has(profile)).toBe(false)
  await render()
  expect(image()).toBe(first)
  view.show("Codex", "Team", "b", selected)
  expect(await render()).toContain("85% Used")
  expect(logo()).not.toBe(profile)
  expect(await render(23)).toContain("◎ Codex")
  expect(image()).toBeUndefined()
  await render()
  expect(logo()).not.toBe(profile)
  view.show("Codex", "", "gone", selected)
  expect(image()).toBeUndefined()
})

test("both rows of the image keep the account and close actions, and the footer still refreshes", async () => {
  const { t, view, render, actions } = await setup(true)
  view.show("OpenAI", "Personal", "p", [{ name: "Codex", accountId: "p", percent: 50 }])
  await render()
  const right = view.x + view.width - 3
  await t.mockMouse.click(view.x + 4, view.y + 1)
  await t.mockMouse.click(view.x + 4, view.y + 2)
  await t.mockMouse.click(right, view.y + 2)
  await t.mockMouse.click(right, view.y + view.height - 2)
  expect(actions).toEqual(["accounts", "accounts", "close", "refresh"])
})
