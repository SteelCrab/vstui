import { describe, expect, test } from "bun:test"
import { bake, bakeIconImages, canvasSize, loadIconMasks, maskOf, type Mask } from "../src/activity-icons"

/** The activity bar's colors of Dark Modern and Light Modern. */
const DARK = { dim: "#868686", bright: "#d7d7d7", background: "#181818" }
const LIGHT = { dim: "#616161", bright: "#1f1f1f", background: "#f8f8f8" }

const ITEMS = ["explorer", "search", "scm", "debug", "agents", "remote", "extensions", "settings"]

/** The `#rrggbb` color and the alpha of a pixel. */
function pixel(data: Uint8Array, width: number, x: number, y: number): [string, number] {
  const at = (y * width + x) * 4
  const hex = [...data.slice(at, at + 3)].map((v) => v.toString(16).padStart(2, "0")).join("")
  return [`#${hex}`, data[at + 3]!]
}

describe("maskOf", () => {
  test("each pixel's alpha, rows read by stride", () => {
    const data = new Uint8Array([9, 9, 9, 10, 0, 0, 0, 0, 9, 9, 9, 20, 0, 0, 0, 0])
    const mask = maskOf({ data, width: 1, height: 2, stride: 8 })
    expect([...mask.alpha]).toEqual([10, 20])
    expect([mask.width, mask.height]).toEqual([1, 2])
  })
})

describe("canvasSize", () => {
  test("a square icon in a square box keeps its size", () => {
    expect(canvasSize({ width: 96, height: 96 }, 1)).toEqual({ width: 96, height: 96 })
  })

  test("the canvas has the box's shape; the icon fills its shorter side", () => {
    // Four cells by two of cells 9 by 20 pixels: a box 36 by 40.
    const tall = canvasSize({ width: 96, height: 96 }, 36 / 40)
    expect(tall).toEqual({ width: 96, height: 107 })
    // Of cells 10 by 18: a box 40 by 36.
    const wide = canvasSize({ width: 96, height: 96 }, 40 / 36)
    expect(wide).toEqual({ width: 107, height: 96 })
    for (const [size, aspect] of [[tall, 36 / 40], [wide, 40 / 36]] as const) {
      // Equal to the box's shape, but for rounding to whole pixels.
      expect(Math.abs(size.width / size.height - aspect)).toBeLessThan(1 / Math.min(size.width, size.height))
    }
  })
})

describe("bake", () => {
  test("a transparent pixel takes the background, an opaque one the color, a part one between; all opaque", () => {
    const mask: Mask = { alpha: new Uint8Array([0, 128, 255]), width: 3, height: 1 }
    const dark = bake(mask, DARK.dim, DARK.background, 3, 1)
    expect([0, 1, 2].map((x) => pixel(dark, 3, x, 0))).toEqual([
      ["#181818", 255],
      // 24 + (134 - 24) * 128 / 255 = 79.2
      ["#4f4f4f", 255],
      ["#868686", 255],
    ])
    const light = bake(mask, LIGHT.bright, LIGHT.background, 3, 1)
    expect([0, 1, 2].map((x) => pixel(light, 3, x, 0))).toEqual([
      ["#f8f8f8", 255],
      // 248 + (31 - 248) * 128 / 255 = 139.1
      ["#8b8b8b", 255],
      ["#1f1f1f", 255],
    ])
  })

  test("the icon is centered on a canvas of the background", () => {
    const mask: Mask = { alpha: new Uint8Array([255, 255, 255, 255]), width: 2, height: 2 }
    const data = bake(mask, "#ffffff", "#000000", 6, 4)
    const rows = [0, 1, 2, 3].map((y) => [0, 1, 2, 3, 4, 5].map((x) => (pixel(data, 6, x, y)[0] === "#ffffff" ? "#" : ".")).join(""))
    expect(rows).toEqual(["......", "..##..", "..##..", "......"])
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(255)
  })
})

describe("bakeIconImages", () => {
  test("every icon in both colors, opaque on the activity bar's background, in the box's shape", () => {
    const masks = loadIconMasks(ITEMS)!
    expect(Object.keys(masks)).toEqual(ITEMS)
    for (const [colors, aspect] of [[DARK, 36 / 40], [LIGHT, 1]] as const) {
      const images = bakeIconImages(masks, colors, aspect)
      expect(Object.keys(images)).toEqual(ITEMS)
      for (const item of ITEMS) {
        const mask = masks[item]!
        const want = canvasSize(mask, aspect)
        for (const [state, fg] of [["dim", colors.dim], ["bright", colors.bright]] as const) {
          const image = images[item]![state]
          const raw = image.raw("rgba8")
          expect([raw.width, raw.height]).toEqual([want.width, want.height])
          for (let i = 3; i < raw.data.length; i += 4) expect(raw.data[i]).toBe(255)
          // Where the icon is transparent, and around it, the background;
          // where it is opaque, its color.
          const left = Math.floor((want.width - mask.width) / 2)
          const top = Math.floor((want.height - mask.height) / 2)
          const at = (i: number) => pixel(raw.data, raw.width, left + (i % mask.width), top + Math.floor(i / mask.width))
          expect(at(mask.alpha.indexOf(0))).toEqual([colors.background, 255])
          expect(at(mask.alpha.indexOf(255))).toEqual([fg, 255])
          if (aspect !== 1) expect(pixel(raw.data, raw.width, 0, 0)).toEqual([colors.background, 255])
          if (aspect !== 1) expect(pixel(raw.data, raw.width, raw.width - 1, raw.height - 1)).toEqual([colors.background, 255])
          image.dispose()
        }
      }
    }
  })

  test("loadIconMasks is null when an icon file is missing", () => {
    expect(loadIconMasks(["no-such-icon"])).toBeNull()
  })
})
