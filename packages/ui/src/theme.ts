// The colors views draw with, from the color theme (color-theme.ts). Views
// read `theme` while they draw, so applying another theme redraws all at once.

import { RGBA, TextAttributes } from "@opentui/core"
import { builtinThemes, loadTheme, type LoadedTheme, type ThemeColors } from "./color-theme"

let current: LoadedTheme = loadTheme(builtinThemes()[0]!)

/** The colors of the theme that applies: Dark Modern until another applies. */
export const theme: ThemeColors = { ...current.colors }

/** Makes `t` the theme views draw with. */
export function applyTheme(t: LoadedTheme): void {
  current = t
  Object.assign(theme, t.colors)
}

export function currentTheme(): LoadedTheme {
  return current
}

const cache = new Map<string, RGBA>()

export function color(hex: string): RGBA {
  let c = cache.get(hex)
  if (!c) {
    c = RGBA.fromHex(hex)
    cache.set(hex, c)
  }
  return c
}

/** Color of a highlight name such as `function.method`. */
export function styleColor(style: string): RGBA {
  return color(current.syntax(style).foreground ?? theme.fg)
}

/** Bold, italic and underline of a highlight name, as text attributes. */
export function styleAttributes(style: string): number {
  const s = current.syntax(style)
  return (s.bold ? TextAttributes.BOLD : 0) | (s.italic ? TextAttributes.ITALIC : 0) | (s.underline ? TextAttributes.UNDERLINE : 0)
}
