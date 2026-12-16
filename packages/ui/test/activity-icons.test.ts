import { describe, expect, test } from "bun:test"
import { loadIconImages, tint } from "../src/activity-icons"

describe("tint", () => {
  test("every pixel takes the color and keeps its alpha", () => {
    const data = new Uint8Array([255, 255, 255, 0, 255, 255, 255, 128, 255, 255, 255, 255])
    expect([...tint({ data, width: 3, height: 1, stride: 12 }, "#0078d4")]).toEqual([
      0, 120, 212, 0, 0, 120, 212, 128, 0, 120, 212, 255,
    ])
  })

  test("rows padded past their pixels are read by stride", () => {
    const data = new Uint8Array([9, 9, 9, 10, 0, 0, 0, 0, 9, 9, 9, 20, 0, 0, 0, 0])
    expect([...tint({ data, width: 1, height: 2, stride: 8 }, "#010203")]).toEqual([1, 2, 3, 10, 1, 2, 3, 20])
  })
})

describe("loadIconImages", () => {
  test("every activity icon, in both colors", () => {
    const items = ["explorer", "search", "scm", "agents", "remote", "extensions", "settings"]
    const images = loadIconImages(items, "#858585", "#ffffff")!
    expect(Object.keys(images)).toEqual(items)
    for (const { dim, bright } of Object.values(images)) {
      expect(dim.info().width).toBe(96)
      expect(bright.info().height).toBe(96)
      expect(dim.info().hasAlpha).toBe(true)
    }
    // A drawn pixel takes each color.
    const bright = images.scm!.bright.raw("rgba8")
    const dim = images.scm!.dim.raw("rgba8")
    let at = -1
    for (let i = 3; i < bright.data.length; i += 4) if (bright.data[i]! > 200) at = i - 3
    expect(at).toBeGreaterThan(-1)
    expect([...bright.data.slice(at, at + 3)]).toEqual([255, 255, 255])
    expect([...dim.data.slice(at, at + 3)]).toEqual([133, 133, 133])
  })

  test("null when an icon file is missing", () => {
    expect(loadIconImages(["no-such-icon"], "#858585", "#ffffff")).toBeNull()
  })
})
