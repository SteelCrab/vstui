import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { themePresets } from "../src/theme-presets"
import { drawThemeSwatch, themeSwatch } from "../src/theme-swatch"

for (const type of ["light", "dark"] as const) {
  test(`${type} preset rows show their workspace icons and four matching colors without leaking outside the row`, () => {
    for (const width of [120, 180]) {
      const forms = new Map<string, string>()
      const presets = themePresets(type)
      for (const preset of presets) {
        const swatch = themeSwatch(preset)
        expect(swatch.style).toBe(preset.appearance.iconStyle)
        const layer = createCanvas(width + 12, 48)
        const ctx = layer.getContext("2d")
        ctx.fillStyle = "#123456"
        drawThemeSwatch(ctx, swatch, 6, 6, width, 36)
        expect(ctx.fillStyle).toBe("#123456")
        const bytes = layer.data()
        const colors = new Set<string>()
        const form: number[] = []
        const iconInk = swatch.style === "bear" ? "#dd9253" : swatch.style === "sheep" ? "#262932" : swatch.colors[2].toLowerCase()
        let outside = 0
        for (let y = 0; y < 48; y++) for (let x = 0; x < width + 12; x++) {
          const offset = (y * (width + 12) + x) * 4
          if (bytes[offset + 3] === 0) continue
          if (x < 6 || x >= width + 6 || y < 6 || y >= 42) outside++
          const color = "#" + bytes.subarray(offset, offset + 3).toString("hex")
          if (x > 42) colors.add(color)
          if (x < 40 && color === iconInk) form.push(offset)
        }
        expect(outside).toBe(0)
        expect(form.length).toBeGreaterThan(0)
        forms.set(swatch.style, form.join(","))
        for (const color of swatch.colors) expect(colors.has(color.toLowerCase())).toBe(true)
      }
      expect(new Set(forms.values()).size).toBe(forms.size)
    }
  })
}
