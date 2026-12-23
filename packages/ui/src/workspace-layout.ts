// Shared by theme files and workbench.chatAppearance. Keep these limits in
// sync with the server's settings schema; themes can also be loaded locally.
export const navActions = ["new", "chats", "chat", "git", "host", "menu"] as const
export type NavAction = typeof navActions[number]

const styles = ["line", "solid", "duo", "puppy", "cat", "folded", "penguin", "crab", "monkey", "snowman"] as const
export type IconStyle = typeof styles[number]
export type Appearance = {
  fontFamily?: string
  fontScale?: number
  iconSize: number
  iconStyle: IconStyle
  iconStyles?: Partial<Record<NavAction | "mark", IconStyle>>
  toolbar: "top" | "center" | "bottom" | "dock"
  sidebarPosition?: "top" | "center" | "bottom"
  dockSize?: number
  dockGap?: number
  dockAlign?: "left" | "center" | "right"
  accent: string
  chatWidth: number
  sidebarWidth?: number
  iconGap: number
  iconOrder: readonly NavAction[]
  showBadge: boolean
  showBranch: boolean
  showProject: boolean
  groupChatsByProject: boolean
  showMachines: boolean
  showMascot: boolean
  animateMascot: boolean
  showGames: boolean
  showSnow: boolean
  showWinterScene: boolean
  showQuickActions: boolean
  showAgentName: boolean
  showPlaceholder: boolean
  showProvider: boolean
  showContext: boolean
  showSendButton: boolean
  headerHeight: number
  chatAlign: "left" | "center" | "right"
  chatPadding: number
  messagePadding: number
  userAlign: "left" | "right"
  userBubble: boolean
  composerPadding: number
  composerMargin: number
  welcomePosition: "center" | "bottom"
}

export const defaults: Appearance = {
  iconSize: 2,
  iconStyle: "cat",
  toolbar: "top",
  accent: "coral",
  chatWidth: 84,
  iconGap: 1,
  iconOrder: navActions,
  showBadge: true,
  showBranch: true,
  showProject: true,
  groupChatsByProject: true,
  showMachines: true,
  showMascot: true,
  animateMascot: true,
  showGames: false,
  showSnow: false,
  showWinterScene: false,
  showQuickActions: true,
  showAgentName: false,
  showPlaceholder: true,
  showProvider: true,
  showContext: true,
  showSendButton: true,
  headerHeight: 3,
  chatAlign: "center",
  chatPadding: 4,
  messagePadding: 2,
  userAlign: "right",
  userBubble: true,
  composerPadding: 3,
  composerMargin: 1,
  welcomePosition: "center",
}

const integer = (min: number, max: number) => (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max

const oneOf = (...options: string[]) => (value: unknown) => typeof value === "string" && options.includes(value)
const boolean = (value: unknown) => typeof value === "boolean"
const iconStyle = oneOf(...styles)
const iconName = oneOf(...navActions, "mark")

export function isFontFamily(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && /^[\p{Alphabetic}\p{N}][\p{Alphabetic}\p{N} ._-]{0,95}$/u.test(value)
}

const checks: Record<keyof Appearance, (value: unknown) => boolean> = {
  fontFamily: isFontFamily,
  fontScale: integer(85, 120),
  iconSize: integer(2, 4),
  iconStyle,
  iconStyles: value => !!value && typeof value === "object" && !Array.isArray(value)
    && Object.entries(value).every(([name, style]) => iconName(name) && iconStyle(style)),
  toolbar: oneOf("top", "center", "bottom", "dock"),
  sidebarPosition: oneOf("top", "center", "bottom"),
  dockSize: integer(2, 4),
  dockGap: integer(0, 5),
  dockAlign: oneOf("left", "center", "right"),
  accent: value => typeof value === "string" && /^(?:coral|blue|green|violet|gold|#[\da-fA-F]{6})$/.test(value),
  chatWidth: integer(40, 160),
  sidebarWidth: integer(5, 32),
  iconGap: integer(0, 5),
  iconOrder: value => Array.isArray(value) && value.length === navActions.length && navActions.every(action => value.includes(action)),
  showBadge: boolean,
  showBranch: boolean,
  showProject: boolean,
  groupChatsByProject: boolean,
  showMachines: boolean,
  showMascot: boolean,
  animateMascot: boolean,
  showGames: boolean,
  showSnow: boolean,
  showWinterScene: boolean,
  showQuickActions: boolean,
  showAgentName: boolean,
  showPlaceholder: boolean,
  showProvider: boolean,
  showContext: boolean,
  showSendButton: boolean,
  headerHeight: integer(1, 5),
  chatAlign: oneOf("left", "center", "right"),
  chatPadding: integer(0, 12),
  messagePadding: integer(0, 8),
  userAlign: oneOf("left", "right"),
  userBubble: boolean,
  composerPadding: integer(0, 8),
  composerMargin: integer(0, 6),
  welcomePosition: oneOf("center", "bottom"),
}

/** Report bad fields individually so a malformed option cannot break the rest of a theme. */
export function parseAppearance(value: unknown, invalid?: (key: string) => void): Partial<Appearance> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid?.("")
    return {}
  }
  const result: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    // Preserve older five-button orders, including the user's pinned last action.
    const item = key === "iconOrder" && Array.isArray(raw) && raw.length === navActions.length - 1
      ? [...raw.slice(0, -1), "host", raw.at(-1)] : raw
    if (Object.hasOwn(checks, key) && checks[key as keyof Appearance](item)) result[key] = item
    else invalid?.(key)
  }
  return result
}
