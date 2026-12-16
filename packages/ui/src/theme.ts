// Colors of the dark theme and of syntax highlight names.

import { RGBA } from "@opentui/core"

export const theme = {
  bg: "#1e1e1e",
  fg: "#cccccc",
  panel: "#181818",
  border: "#2b2b2b",
  dim: "#858585",
  faint: "#6e6e6e",
  bright: "#ffffff",
  accent: "#4fc1ff",
  lineNumber: "#6e7681",
  currentLine: "#282828",
  selection: "#264f78",
  cursor: "#aeafad",
  treeSelected: "#37373d",
  treeSelectedFocused: "#04395e",
  tabInactive: "#8b8b8b",
  modified: "#e2c08d",
  error: "#f14c4c",
  ok: "#73c991",
  findMatch: "#623315",
  widget: "#252526",
  input: "#313131",
  inputFocused: "#3c3c3c",
  toggleOn: "#1f4f73",
  added: "#81b88b",
  untracked: "#73c991",
  deleted: "#c74e39",
  conflict: "#e4676b",
  badge: "#0078d4",
  button: "#0e639c",
  gutterAdded: "#2ea043",
  gutterModified: "#0078d4",
  gutterRemoved: "#f85149",
  warning: "#cca700",
  info: "#3794ff",
  /** Backgrounds of text with a problem, under its underline. */
  errorBg: "#4b1d1d",
  warningBg: "#3d3416",
  infoBg: "#1b3147",
  /** VS Code's `terminal.foreground`; the background is the panel's. */
  terminalForeground: "#cccccc",
  /** `statusBar.debuggingBackground`: the status bar while debugging. */
  debugging: "#cc6633",
  /** `debugIcon.breakpointForeground` and `…UnverifiedForeground`. */
  breakpoint: "#e51400",
  breakpointUnverified: "#848484",
  /** The arrow at the line the program stopped at, and that line's background
   * (`editor.stackFrameHighlightBackground` over the editor). */
  stackFrame: "#ffcc00",
  stackFrameBg: "#4b4b18",
  /** A frame of the stack that is not the top one (`editor.focusedStackFrameHighlightBackground`). */
  focusedFrameBg: "#2b3d22",
  /** The debug toolbar's icons (`debugIcon.*Foreground`). */
  debugIcon: "#75beff",
  debugRestart: "#89d185",
  debugStop: "#f48771",
  /** Names and values in the debug views (`debugTokenExpression.*`). */
  variableName: "#c586c0",
  debugString: "#ce9178",
  debugNumber: "#b5cea8",
  debugBoolean: "#4e94ce",
} as const

/** VS Code's `terminal.ansiBlack` to `terminal.ansiBrightWhite` (Dark Modern). */
export const terminalAnsi: readonly string[] = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#e5e5e5",
]

const syntax: Record<string, string> = {
  attribute: "#dcdcaa",
  comment: "#6a9955",
  constant: "#4fc1ff",
  "constant.builtin": "#569cd6",
  constructor: "#4ec9b0",
  escape: "#d7ba7d",
  function: "#dcdcaa",
  "function.macro": "#4ec9b0",
  keyword: "#569cd6",
  label: "#c8c8c8",
  module: "#4ec9b0",
  number: "#b5cea8",
  operator: "#d4d4d4",
  property: "#9cdcfe",
  punctuation: "#d4d4d4",
  string: "#ce9178",
  "string.special": "#d16969",
  tag: "#569cd6",
  type: "#4ec9b0",
  variable: "#9cdcfe",
  "variable.builtin": "#569cd6",
  "variable.parameter": "#9cdcfe",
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

/** Color of a highlight name; `function.method` falls back to `function`. */
export function styleColor(style: string): RGBA {
  for (let name = style; name; name = name.slice(0, Math.max(0, name.lastIndexOf(".")))) {
    const hex = syntax[name]
    if (hex) return color(hex)
  }
  return color(theme.fg)
}
