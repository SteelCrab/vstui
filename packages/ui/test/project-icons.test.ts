import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { drawProjectIcon, projectColor, projectColors, projectMarks } from "../src/project-icons"

function render(icon: string, color = "#4733AC", size = 32): Buffer {
  const canvas = createCanvas(size + 10, size + 16)
  const ctx = canvas.getContext("2d")
  drawProjectIcon(ctx, icon, color, size / 2 + 5, size / 2 + 8, size)
  return canvas.data()
}

test("project presets keep the old order and fit the stored four-cell limit", () => {
  expect(projectMarks.slice(0, 10)).toEqual(["◆", "✦", "●", "🐈", "🐶", "🦀", "🌱", "🚀", "🎨", "🔧"])
  for (const mark of ["🐱", "📁", "⑂", "</>", ">_"]) expect(projectMarks).toContain(mark)
  expect(projectMarks.length).toBeGreaterThanOrEqual(24)
  expect(projectMarks.every(mark => Bun.stringWidth(mark) <= 4)).toBe(true)
  expect(new Set(projectMarks).size).toBe(projectMarks.length)
})

test("a custom color overrides the deterministic root palette without changing the default", () => {
  expect(new Set(projectColors).size).toBeGreaterThanOrEqual(12)
  const root = "/work/개발"
  const initial = projectColor(root)
  expect(projectColors).toContain(initial)
  expect(projectColor(root, "#Aa77BC")).toBe("#Aa77BC")
  for (const value of ["#abc", "ff9900", "#abcdeg", "#77777700", "", undefined]) {
    expect(projectColor(root, value)).toBe(initial)
  }
  const palette = new Set(Array.from({ length: 24 }, (_, i) => projectColor("/work/" + String.fromCharCode(65 + i))))
  expect(palette).toEqual(new Set(projectColors))
})

test("small project tiles are distinct and keep all pixels within the requested bounds", () => {
  for (const size of [16, 32]) {
    const shapes = new Set<string>()
    for (const icon of projectMarks) {
      const raw = render(icon, "#000000", size)
      const pixels: number[] = []
      for (let i = 0; i < raw.length; i += 4) {
        if (!raw[i + 3]) continue
        const x = (i / 4) % (size + 10) - 5
        const y = Math.floor((i / 4) / (size + 10)) - 8
        if (Math.min(x, y) < 0 || Math.max(x, y) >= size) throw new Error(icon + " overflowed its tile")
        if (raw[i]! >= 128) pixels.push(i)
      }
      expect(pixels.length, icon).toBeGreaterThan(10)
      shapes.add(pixels.join(","))
    }
    expect(shapes.size).toBe(projectMarks.length)
  }
})

test("an empty icon uses the folder, custom marks use text, and light tiles invert the foreground", () => {
  expect(render("")).toEqual(render("📁"))
  const marks = ["", "AB", "ABCD", "🐰", "개발"].map(icon => render(icon).toString("base64"))
  expect(new Set(marks).size).toBe(marks.length)
  const center = (24 * 42 + 21) * 4
  expect(render("●", "#FFFFFF")[center]).toBeLessThan(40)
  expect(render("●", "#000000")[center]).toBe(255)
  expect(render("●", "#000000", 0).every(value => value === 0)).toBe(true)
})

test("the puppy has separate hanging ears, eyes, a nose and a mouth on both dark and light project tiles", () => {
  for (const color of ["#000000", "#ffffff"]) {
    const size = 96
    const bytes = render("🐶", color, size)
    const foreground = (x: number, y: number) => {
      const col = 5 + Math.floor((x + 4) * 3)
      const row = 8 + Math.floor((y + 4) * 3)
      const light = bytes[(row * (size + 10) + col) * 4]! > 128
      return color === "#000000" ? light : !light
    }
    for (const mirror of [false, true]) {
      const point = (x: number, y: number) => foreground(mirror ? 24 - x : x, y)
      expect(point(2, 13)).toBe(true)
      expect(point(4.9, 13)).toBe(false)
      expect(point(6, 13)).toBe(true)
      expect(point(8.6, 11)).toBe(false)
      expect(point(10.2, 17.9)).toBe(false)
    }
    expect(foreground(12, 14.5)).toBe(false)
    expect(foreground(12, 20)).toBe(true)
  }
})
