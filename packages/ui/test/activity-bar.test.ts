// The activity bar on a test terminal: its cells, the active indicator,
// hover, and the icon images it bakes for the theme.

import { afterEach, describe, expect, test } from "bun:test"
import { ImageRenderable, NativeImage, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { builtinThemes, loadTheme } from "../src/color-theme"
import { ActivityBar, iconSet, type Icons } from "../src/panels"
import { applyTheme, currentTheme, theme } from "../src/theme"

const before = currentTheme()
let t: TestRendererSetup | null = null

afterEach(async () => {
  await t?.dispose()
  t = null
  applyTheme(before)
})

function useTheme(label: string): void {
  applyTheme(loadTheme(builtinThemes().find((info) => info.label === label)!))
}

/** An activity bar alone on a test terminal `height` rows tall; with
 * `kitty`, the terminal draws images. */
async function setup(options: { icons?: Icons; kitty?: boolean; height?: number; active?: ActivityBar["active"] } = {}) {
  t = await createTestRenderer({ width: 30, height: options.height ?? 23 })
  const bar = new ActivityBar(t.renderer, options.icons ?? iconSet(undefined), () => {})
  bar.active = options.active === undefined ? "explorer" : options.active
  t.renderer.root.add(bar)
  if (options.kitty) setRendererCapabilities(t.renderer, { kitty_graphics: true })
  await t.renderOnce()
  return { t, bar }
}

const hex = (c: { toInts(): number[] }) => `#${c.toInts().slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("")}`

/** The character and colors of a cell. */
function cell(t: TestRendererSetup, x: number, y: number): { char: string; fg: string; bg: string } {
  let at = 0
  for (const span of t.captureSpans().lines[y]!.spans) {
    if (x < at + span.width) return { char: [...span.text][x - at] ?? " ", fg: hex(span.fg), bg: hex(span.bg) }
    at += span.width
  }
  throw new Error(`no cell at ${x},${y}`)
}

/** Column 0 of rows `from` to `to`: where the indicator is. */
function indicator(t: TestRendererSetup, from: number, to: number): string {
  return Array.from({ length: to - from + 1 }, (_, i) => cell(t, 0, from + i).char).join("")
}

/** The icon images with a source, from the top. */
function images(bar: ActivityBar): ImageRenderable[] {
  return (bar.getChildren() as Renderable[]).filter((n): n is ImageRenderable => n instanceof ImageRenderable && n.source !== undefined)
}

/** The colors of an image's pixels, as `#rrggbb`, and whether every pixel is opaque. */
function pixels(view: ImageRenderable): { colors: Set<string>; opaque: boolean; width: number; height: number; corner: string } {
  const raw = (view.source as NativeImage).raw("rgba8")
  const colors = new Set<string>()
  let opaque = true
  for (let i = 0; i < raw.data.length; i += 4) {
    colors.add(`#${[...raw.data.slice(i, i + 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`)
    if (raw.data[i + 3] !== 255) opaque = false
  }
  const corner = `#${[...raw.data.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`
  return { colors, opaque, width: raw.width, height: raw.height, corner }
}

describe("glyph tiles", () => {
  for (const [label, background] of [["Dark Modern", "#181818"], ["Light Modern", "#f8f8f8"]] as const) {
    for (const [name, icons] of [["Nerd Font", iconSet("nerd")], ["no image support", iconSet(undefined)]] as const) {
      test(`every cell has the activity bar's background: ${label}, ${name}`, async () => {
        useTheme(label)
        const { t } = await setup({ icons, active: "search" })
        expect(theme.activityBar).toBe(background)
        expect(cell(t, 2, 1).char).toBe(icons.glyph.explorer)
        for (let y = 0; y < 23; y++) for (let x = 0; x < 6; x++) expect(`${x},${y} ${cell(t, x, y).bg}`).toBe(`${x},${y} ${background}`)
      })
    }
  }
})

describe("the active indicator", () => {
  test("a glyph tile's whole height, centered on its glyph, as VS Code's spans its item", async () => {
    const { t, bar } = await setup()
    expect(indicator(t, 0, 2)).toBe("▌▌▌")
    // 23 rows: five views, More in the sixth tile (rows 15 to 17), settings at the bottom.
    bar.active = "settings"
    await t.renderOnce()
    expect(indicator(t, 0, 2)).toBe("   ")
    expect(indicator(t, 20, 22)).toBe("▌▌▌")
    bar.active = "extensions"
    await t.renderOnce()
    expect(cell(t, 2, 16).char).toBe("…")
    expect(indicator(t, 15, 17)).toBe("▌▌▌")
  })

  test("an image tile: the image's two rows, below the tile's blank row", async () => {
    const { t, bar } = await setup({ kitty: true })
    expect(images(bar).length).toBe(6)
    expect(indicator(t, 0, 2)).toBe(" ▌▌")
    bar.active = "settings"
    await t.renderOnce()
    expect(indicator(t, 20, 22)).toBe(" ▌▌")
    // More is a glyph.
    bar.active = "extensions"
    await t.renderOnce()
    expect(indicator(t, 15, 17)).toBe("▌▌▌")
  })
})

describe("hover", () => {
  test("an inactive glyph takes the active color under the mouse", async () => {
    const { t } = await setup({ icons: iconSet("nerd") })
    expect(cell(t, 2, 4).fg).toBe(theme.activityBarInactiveFg)
    await t.mockMouse.moveTo(3, 5)
    await t.renderOnce()
    expect(cell(t, 2, 4).fg).toBe(theme.activityBarFg)
    // No indicator: the view does not show.
    expect(indicator(t, 3, 5)).toBe("   ")
    await t.mockMouse.moveTo(2, 16)
    await t.renderOnce()
    expect(cell(t, 2, 4).fg).toBe(theme.activityBarInactiveFg)
    expect(cell(t, 2, 16).fg).toBe(theme.activityBarFg)
    await t.mockMouse.moveTo(20, 5)
    await t.renderOnce()
    expect(cell(t, 2, 16).fg).toBe(theme.activityBarInactiveFg)
  })

  test("an inactive image takes the active color under the mouse", async () => {
    const { t, bar } = await setup({ kitty: true })
    const search = () => images(bar)[1]!
    expect(pixels(search()).colors.has(theme.activityBarFg)).toBe(false)
    await t.mockMouse.moveTo(2, 5)
    await t.renderOnce()
    expect(pixels(search()).colors.has(theme.activityBarFg)).toBe(true)
    await t.mockMouse.moveTo(20, 5)
    await t.renderOnce()
    expect(pixels(search()).colors.has(theme.activityBarFg)).toBe(false)
  })
})

describe("icon images", () => {
  test("opaque on the activity bar's background, filling the cell box, the gear too", async () => {
    const { bar } = await setup({ kitty: true })
    const shown = images(bar)
    // Five views and the gear; More is a glyph.
    expect(shown.map((v) => [v.x, v.y, v.width, v.height])).toEqual([1, 4, 7, 10, 13, 21].map((y) => [1, y, 4, 2]))
    for (const view of shown) {
      expect(view.fit).toBe("fill")
      const p = pixels(view)
      expect(p.opaque).toBe(true)
      expect(p.corner).toBe("#181818")
      // Cells of unknown size are taken as 1:2: four by two is square.
      expect([p.width, p.height]).toEqual([96, 96])
    }
    // The active view is bright, the others dim.
    expect(pixels(shown[0]!).colors.has(theme.activityBarFg)).toBe(true)
    expect(pixels(shown[1]!).colors.has(theme.activityBarInactiveFg)).toBe(true)
    expect(pixels(shown[1]!).colors.has(theme.activityBarFg)).toBe(false)
  })

  test("baked again in the cell box's shape when the terminal tells its cell size", async () => {
    const { t, bar } = await setup({ kitty: true })
    // Cells 9 pixels by 20: the box is 36 by 40.
    for (const view of bar.getChildren()) Object.defineProperty(view, "cellAspectRatio", { get: () => 20 / 9 })
    await t.renderOnce()
    for (const view of images(bar)) {
      const p = pixels(view)
      expect([p.width, p.height]).toEqual([96, 107])
      expect(p.opaque).toBe(true)
    }
  })

  test("baked again with a theme's colors", async () => {
    const { t, bar } = await setup({ kitty: true })
    useTheme("Light Modern")
    await t.renderOnce()
    for (const view of images(bar)) {
      const p = pixels(view)
      expect(p.corner).toBe("#f8f8f8")
      expect(p.opaque).toBe(true)
    }
    expect(pixels(images(bar)[0]!).colors.has("#1f1f1f")).toBe(true)
    expect(pixels(images(bar)[1]!).colors.has("#616161")).toBe(true)
  })
})
