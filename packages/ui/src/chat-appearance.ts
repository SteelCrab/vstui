import { currentTheme, theme } from "./theme"
import { defaults, parseAppearance, type Appearance } from "./workspace-layout"

export { defaults, type Appearance } from "./workspace-layout"

export const APPEARANCE_KEY = "workbench.chatAppearance"
const colors = {
  coral: ["#ff906c", "#c74628"],
  blue: ["#7abaff", "#175dcc"],
  green: ["#69d7ad", "#067451"],
  violet: ["#c2a0ff", "#7337bf"],
  gold: ["#f1c461", "#966200"],
} as const

export function accentColor(name: string): string {
  const type = currentTheme().type
  if (type === "hc") return theme.accent
  if (/^#[\da-f]{6}$/i.test(name)) return name
  const pair = Object.hasOwn(colors, name) ? colors[name as keyof typeof colors] : colors.coral
  return pair[type === "light" ? 1 : 0]
}

/** Explicit user overrides follow the selected theme, including its live preview. */
export function appearance(value?: unknown, viewport?: { width: number; height: number }): Appearance {
  const current = currentTheme()
  const user = parseAppearance(value)
  const iconSize = viewport && viewport.width >= 160 && viewport.height >= 40 ? 3 : defaults.iconSize
  const inherited = { ...defaults, iconSize, accent: current.workspace.accent ?? defaults.accent, ...current.appearance }
  const result = { ...inherited, ...user }
  if (inherited.iconStyles && user.iconStyles) result.iconStyles = { ...inherited.iconStyles, ...user.iconStyles }
  return result
}
