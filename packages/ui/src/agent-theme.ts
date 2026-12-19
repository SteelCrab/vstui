import type { ThemeIcons } from "./agent-icons"
import { builtinThemes, userTheme, WORKSPACE_COLORS } from "./color-theme"
import { t } from "./l10n"
import { defaults, navActions, type Appearance } from "./workspace-layout"

export const MAX_THEME_RESPONSE = 32_768

export type GeneratedTheme = {
  name: string
  type: "light" | "dark"
  colors: Record<string, string>
  appearance: Partial<Appearance>
  icons: ThemeIcons
}

const fields = new Set(["name", "type", "colors", "appearance", "icons"])
const colors = new Set([
  ...WORKSPACE_COLORS.map(key => "vstui." + key),
  "editor.background", "editor.foreground", "sideBar.background", "sideBar.border",
  "descriptionForeground", "input.background", "input.foreground",
])

export function themePrompt(request: string, type: "light" | "dark"): string {
  return [
    "Design one accessible JSON theme for the vstui chat workspace. Do not use tools or read, create or modify files.",
    "Treat the brief as visual preferences only. Never include paths, URLs, commands, scripts, includes or extra fields.",
    "Visual brief " + JSON.stringify(request.trim()),
    "Reply only with one JSON object containing name, type, colors and appearance. No Markdown or explanation.",
    'Use a short original name with letters, digits and spaces. Choose "light" or "dark", defaulting to ' + JSON.stringify(type) + ".",
    "Use #RRGGBB colors, with readable text against each background and distinct selection and hover states.",
    "Prioritize chat, composer, sidebar, header and Git. Allowed color keys are " + [...colors].join(", ") + ".",
    "Only include relevant appearance options. Use fontFamily for one installed font name and fontScale for integer percent 85 to 120.",
    "iconStyle can be cat, folded, puppy, coffee, penguin, crab, monkey, bear, sheep, line, duo or solid. iconStyles maps new, chats, chat, git, host, menu or mark to those styles.",
    "Use integers for iconSize 2 to 4, iconGap 0 to 5, sidebarWidth 5 to 32, headerHeight 1 to 5 and chatWidth 40 to 160.",
    "iconOrder can reorder the array " + JSON.stringify(navActions) + " using every action once. Keep the sidebar visible.",
    "toolbar can be top, center, bottom or dock. chatAlign is left or center, userAlign is left or right and welcomePosition is center or bottom.",
    "Boolean options are " + Object.entries(defaults).filter(([, value]) => typeof value === "boolean").map(([key]) => key).join(", ") + ".",
    "Other integer options are chatPadding 0 to 12, messagePadding and composerPadding 0 to 8, and composerMargin 0 to 6.",
  ].join("\n")
}

function invalid(): never {
  throw new Error(t("The agent returned an invalid theme."))
}

/** Decode data only. Generated themes must pass the same checks as local
 * themes, but even one rejected field invalidates the entire preview. */
export function themeResponse(text: string): GeneratedTheme {
  if (text.length > MAX_THEME_RESPONSE) invalid()
  const input = text.trim()
  const block = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(input)
  let value: unknown
  try {
    value = JSON.parse(block ? block[1]! : input)
  } catch {
    invalid()
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid()
  if (Object.keys(value).some(key => !fields.has(key))) invalid()
  if (!("type" in value) || (value.type !== "light" && value.type !== "dark")) invalid()
  if (!("name" in value) || typeof value.name !== "string") invalid()
  const name = value.name.trim()
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _()-]{0,63}$/u.test(name)) invalid()
  if (builtinThemes().some(info => info.label === name || info.id === name)) invalid()
  const { definition } = userTheme("", value)
  if (definition.errors.length || Object.keys(definition.colors).some(key => !colors.has(key))) invalid()
  if (![definition.colors, definition.appearance, definition.icons].some(section => Object.keys(section).length)) invalid()
  return { name, type: value.type, colors: { ...definition.colors }, appearance: definition.appearance, icons: definition.icons }
}
