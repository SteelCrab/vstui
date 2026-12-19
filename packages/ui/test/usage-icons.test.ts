import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { UsageBar, WorkspaceNav } from "../src/agent-workspace"
import { iconSet } from "../src/panels"
import { isUsageIcon, usageGlyphs, usageIcon, usageInk, usageLogo, type UsageIcon } from "../src/usage-icons"

const providers: [string, UsageIcon][] = [
  ["Codex", "openai"], ["Claude", "claude"], ["Antigravity", "antigravity"],
  ["Grok (xAI)", "grok"], ["OpenCode Go", "opencode"], ["MiniMax", "minimax"],
  ["Cursor", "cursor"], ["GitHub Copilot", "copilot"], ["GLM Coding Plan", "glm"], ["DeepSeek API", "deepseek"],
]

test("all account providers have separate two-cell glyphs and profile names never override their provider", () => {
  const glyphs = new Set<string>()
  for (const [name, kind] of providers) {
    expect(usageIcon(name)).toBe(kind)
    expect(usageIcon(name.toUpperCase() + " · Claude Code")).toBe(kind)
    const glyph = usageGlyphs[kind][0]!
    expect(Bun.stringWidth(glyph)).toBe(2)
    glyphs.add(glyph.trim())
  }
  expect(glyphs.size).toBe(providers.length)
  expect(usageIcon("Anthropic")).toBe("claude")
  expect(usageIcon("OpenAI")).toBe("openai")
  expect(usageIcon("Google Gemini")).toBe("antigravity")
  expect(usageIcon("xAI")).toBe("grok")
  expect(usageIcon("custom · Codex")).toBeUndefined()
  expect(usageIcon("mycursor")).toBeUndefined()
  expect(isUsageIcon("constructor")).toBe(false)
})

test("marks remain distinct without color and stay inside the requested area on both large and small surfaces", () => {
  for (const size of [18, 32]) {
    const shapes = new Set<string>()
    const side = size + 8
    for (const [, kind] of providers) {
      const canvas = createCanvas(side, side)
      const ctx = canvas.getContext("2d")
      usageLogo(ctx, kind, side / 2, side / 2, "#000000", size)
      const raw = canvas.data()
      const pixels: number[] = []
      for (let i = 0; i < side * side; i++) {
        if (!raw[i * 4 + 3]) continue
        const x = i % side
        const y = Math.floor(i / side)
        if (x < 4 || x >= size + 4 || y < 4 || y >= size + 4) throw new Error(kind + " exceeds the icon bounds")
        pixels.push(i)
      }
      expect(pixels.length).toBeGreaterThan(size * size / 5)
      shapes.add(pixels.join(","))
    }
    expect(shapes.size).toBe(providers.length)
  }
  for (const name of ["claude", "antigravity", "minimax", "deepseek"] as const) {
    expect(usageInk(name, "#555555", true)).not.toBe(usageInk(name, "#555555", false))
  }
  expect(usageInk("openai", "#334455", true)).toBe("#334455")
})

test("the footer reuses all ten images and returns to the same glyph widths when graphics turn off", async () => {
  const t = await createTestRenderer({ width: 160, height: 3 })
  try {
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const nav = new WorkspaceNav(t.renderer, iconSet(undefined), () => {})
    const bar = new UsageBar(t.renderer, nav, () => {})
    t.renderer.root.add(nav)
    t.renderer.root.add(bar)
    bar.visible = true
    bar.usage = providers.map(([name], i) => ({ name, percent: i }))
    const render = async () => {
      await t.renderOnce()
      await t.renderOnce()
      return bar.getChildren().filter((child): child is ImageRenderable => child instanceof ImageRenderable && !!child.source)
    }
    const icons = await render()
    expect(icons).toHaveLength(providers.length)
    const images = icons.map(icon => icon.source as NativeImage)
    expect(new Set(images.map(image => Buffer.from(image.raw("rgba8").data).toString("base64"))).size).toBe(providers.length)
    const next = await render()
    next.forEach((icon, i) => expect(icon.source).toBe(images[i]))
    setRendererCapabilities(t.renderer, { kitty_graphics: false })
    expect(await render()).toHaveLength(0)
    const row = t.captureCharFrame().split("\n")[bar.y]!
    providers.forEach(([, kind], i) => {
      expect(row.slice(icons[i]!.x, icons[i]!.x + 5)).toBe(usageGlyphs[kind][0] + " " + i + "%")
    })
  } finally {
    await t.dispose()
  }
})
