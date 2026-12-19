import { expect, test } from "bun:test"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { iconSlots } from "../src/agent-icons"
import { loadIconMasks } from "../src/activity-icons"
import { WorkspaceNav } from "../src/agent-workspace"
import { animalPortrait, portraits } from "../src/animal-portrait"
import { mascotMask, mascotText } from "../src/mascot-icons"
import { iconSet } from "../src/panels"
import { applyTheme, currentTheme } from "../src/theme"
import type { IconStyle } from "../src/workspace-layout"

const styles = ["coffee", "penguin", "crab", "monkey"] as const

test("bear and sheep have distinct cached color portraits and a five-row text fallback", () => {
  for (const style of ["bear", "sheep"] as const) {
    expect(portraits[style].map(row => Bun.stringWidth(row))).toEqual([12, 12, 12, 12, 12])
    const icon = animalPortrait(style)
    if (!icon) throw Error("Missing portrait " + style)
    expect(animalPortrait(style)).toBe(icon)
    expect(icon.data()[3]).toBe(0)
    expect(icon.data()[(96 * 192 + 96) * 4 + 3]).toBe(255)
  }
  expect(animalPortrait("bear")!.data().equals(animalPortrait("sheep")!.data())).toBe(false)
})

test("all four families have distinct masks for each action and the welcome mascot", () => {
  const shapes = new Set<string>()
  for (const style of styles) {
    for (const slot of iconSlots) {
      const mask = mascotMask(style, slot)
      if (!mask) throw new Error("Missing mascot graphics")
      expect([mask.width, mask.height]).toEqual([128, 128])
      expect(mask.alpha.includes(255)).toBe(true)
      expect(mask.alpha.includes(0)).toBe(true)
      expect(mask.alpha.some(a => a > 40 && a < 100)).toBe(true)
      shapes.add(Buffer.from(mask.alpha).toString("base64"))
    }
  }
  expect(shapes.size).toBe(styles.length * iconSlots.length)
})

test("all mascot text variants fit their original hit targets without losing the action", () => {
  for (const rows of [2, 3, 4]) {
    const drawings = new Set<string>()
    for (const style of styles) {
      for (const slot of iconSlots) {
        const lines = mascotText(style, slot, rows)
        expect(lines).toHaveLength(slot === "mark" ? 5 : rows)
        expect(lines.every(line => !line.includes("@") && Bun.stringWidth(line) === (slot === "mark" ? 12 : rows * 2))).toBe(true)
        drawings.add(lines.join("\n"))
      }
    }
    expect(drawings.size).toBe(styles.length * iconSlots.length)
  }
})

test("non-ear mascot themes share line navigation icons while preserving explicit artwork and text fallback", async () => {
  const t = await createTestRenderer({ width: 100, height: 36 })
  const theme = currentTheme()
  try {
    const nav = new WorkspaceNav(t.renderer, iconSet(undefined), () => {})
    t.renderer.root.add(nav)
    nav.visible = true
    nav.height = 36
    const render = async (style: IconStyle) => {
      nav.appearance = { ...nav.appearance, iconSize: 3, iconStyle: style }
      nav.layoutFor(100, 36)
      await t.renderOnce()
      await t.renderOnce()
      return nav.getChildren().filter((child): child is ImageRenderable => child instanceof ImageRenderable && child.width === 6 && !!child.source)
    }
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const line = (await render("line")).map(icon => icon.source as NativeImage)
    expect(line).toHaveLength(6)
    for (const style of ["puppy", ...styles] as const) {
      const images = await render(style)
      expect(images).toHaveLength(6)
      images.forEach((icon, i) => expect(icon.source).toBe(line[i]))
    }
    nav.appearance = { ...nav.appearance, iconStyles: { new: "cat", chat: "folded", git: "puppy" } }
    const mixed = await render("crab")
    expect(mixed.map((icon, i) => icon.source === line[i])).toEqual([false, true, false, true, true, true])
    nav.appearance = { ...nav.appearance, iconStyles: undefined }
    applyTheme({ ...theme, icons: { new: Array(16).fill("########........") } })
    const custom = (await render("penguin"))[0]!.source
    expect((await render("coffee"))[0]!.source).toBe(custom)
    setRendererCapabilities(t.renderer, { kitty_graphics: false })
    expect(await render("crab")).toHaveLength(0)
    expect(t.captureCharFrame()).toContain("███   ")
    expect(t.captureCharFrame()).toContain("○ ○ ○")
    expect(t.captureCharFrame()).not.toContain("⋎ •• ⋎")
  } finally {
    applyTheme(theme)
    await t.dispose()
  }
})

test("each puppy action has a distinct symbol inside the ears, with a tongue reserved for the welcome mark", () => {
  const keys = iconSlots.map(slot => "workspace-puppy-" + slot)
  const art = loadIconMasks(keys)
  if (!art) throw Error("Missing puppy icons")
  const symbols = new Set<string>()
  for (const key of keys) {
    const mask = art[key]!
    const value = (x: number, y: number) => mask.alpha[Math.floor(y * 4) * mask.width + Math.floor(x * 4)]!
    expect([mask.width, mask.height]).toEqual([128, 128])
    expect(value(3, 15)).toBe(255)
    expect(value(29, 15)).toBe(255)
    for (const x of [8.5, 23.5]) {
      for (let y = 10; y < 23; y++) expect(value(x, y)).toBeLessThan(120)
    }
    const symbol = mask.alpha.filter((a, i) => i % 128 >= 35 && i % 128 < 93 && a > 128)
    expect(symbol.length).toBeGreaterThan(80)
    symbols.add(Buffer.from(mask.alpha).toString("base64"))
    expect(value(16, 25) > 128).toBe(key === "workspace-puppy-mark")
  }
  expect(symbols.size).toBe(keys.length)
})
