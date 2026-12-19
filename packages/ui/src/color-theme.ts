// Color themes in VS Code's format: `colors` (workbench color ids),
// `tokenColors` (TextMate scopes), `include` of a parent theme. Built-in
// themes are in packages/ui/themes; extensions contribute more.

import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { parseIcons, type ThemeIcons } from "./agent-icons"
import type { ExtensionInfo } from "./extensions/protocol"
import { parseJsonc } from "./jsonc"
import { t } from "./l10n"
import type { PickerItem } from "./picker"
import { parseAppearance, type Appearance } from "./workspace-layout"

export type ThemeType = "dark" | "light" | "hc"

/** A theme to choose: `id` is VS Code's `workbench.colorTheme` value. An
 * extension's theme has the extension's name and folder (`root`): its
 * files must be in that folder. */
export type ThemeInfo = { id: string; label: string; uiTheme: string; path: string; extension?: string; root?: string } & (
  | { user?: false }
  | { user: true; definition: UserDefinition }
)

export type TokenRule = { scopes: string[]; foreground?: string; fontStyle?: string }

export type TokenStyle = { foreground: string | undefined; bold: boolean; italic: boolean; underline: boolean }

/** What vstui draws with, and the workbench color ids each takes, the first
 * a theme sets winning; else the default of the theme type (dark, light,
 * high contrast). `@field` is another field's value. A color with alpha is
 * blended over `over` (the editor background unless said). */
const FIELDS = [
  ["bg", ["editor.background"], ["#1E1E1E", "#FFFFFF", "#000000"]],
  ["fg", ["editor.foreground", "foreground"], ["#D4D4D4", "#000000", "#FFFFFF"]],
  ["panel", ["sideBar.background"], ["#252526", "#F3F3F3", "#000000"]],
  ["border", ["sideBar.border", "editorGroup.border", "panel.border", "contrastBorder"], ["#2B2B2B", "#E5E5E5", "#6FC3DF"], "panel"],
  ["dim", ["descriptionForeground"], ["#9D9D9D", "#717171", "#FFFFFF"], "panel"],
  ["bright", ["tab.activeForeground"], ["#FFFFFF", "#333333", "#FFFFFF"]],
  ["accent", ["list.highlightForeground"], ["#2AAAFF", "#0066BF", "#F38518"]],
  ["lineNumber", ["editorLineNumber.foreground"], ["#858585", "#237893", "#FFFFFF"]],
  ["lineNumberActive", ["editorLineNumber.activeForeground"], ["#C6C6C6", "#0B216F", "#FFFFFF"]],
  // A theme with only `editor.lineHighlightBorder` draws a frame, which a
  // terminal cannot: such a line gets the default fill.
  ["currentLine", ["editor.lineHighlightBackground"], ["#282828", "#EEEEEE", "@bg"]],
  ["selection", ["editor.selectionBackground"], ["#264F78", "#ADD6FF", "#FFFFFF"]],
  /** Empty: selected text keeps its token colors. */
  ["selectionFg", ["editor.selectionForeground"], ["", "", "#000000"]],
  ["cursor", ["editorCursor.foreground"], ["#AEAFAD", "#000000", "#FFFFFF"]],
  ["treeSelected", ["list.inactiveSelectionBackground"], ["#37373D", "#E4E6F1", "@panel"], "panel"],
  ["treeSelectedFocused", ["list.activeSelectionBackground"], ["#04395E", "#0060C0", "#0F4A85"], "panel"],
  ["listSelectionFg", ["list.activeSelectionForeground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "treeSelectedFocused"],
  ["tabsBg", ["editorGroupHeader.tabsBackground"], ["#252526", "#F3F3F3", "#000000"]],
  ["tabActiveBg", ["tab.activeBackground"], ["@bg", "@bg", "@bg"]],
  ["tabInactiveBg", ["tab.inactiveBackground"], ["#2D2D2D", "#ECECEC", "#000000"], "tabsBg"],
  ["tabInactive", ["tab.inactiveForeground"], ["#FFFFFF80", "#333333B3", "#FFFFFF"], "tabInactiveBg"],
  ["tabBorderTop", ["tab.activeBorderTop", "focusBorder"], ["#007FD4", "#0090F1", "#F38518"]],
  ["modified", ["gitDecoration.modifiedResourceForeground"], ["#E2C08D", "#895503", "#E2C08D"], "panel"],
  ["error", ["errorForeground", "editorError.foreground"], ["#F48771", "#A1260D", "#F48771"]],
  ["ok", ["testing.iconPassed"], ["#73C991", "#388A34", "#73C991"]],
  ["findMatch", ["editor.findMatchHighlightBackground"], ["#EA5C0055", "#EA5C0055", "#EA5C0055"]],
  ["widget", ["quickInput.background", "editorWidget.background"], ["#252526", "#F3F3F3", "#0C141F"]],
  ["input", ["input.background"], ["#3C3C3C", "#FFFFFF", "#000000"], "panel"],
  ["faint", ["input.placeholderForeground"], ["#A6A6A6", "#767676", "#B3B3B3"], "input"],
  ["toggleOn", ["inputOption.activeBackground"], ["#007FD466", "#007FD433", "#0F4A85"], "input"],
  ["added", ["gitDecoration.addedResourceForeground"], ["#81B88B", "#587C0C", "#A1E3AD"], "panel"],
  ["untracked", ["gitDecoration.untrackedResourceForeground"], ["#73C991", "#007100", "#73C991"], "panel"],
  ["deleted", ["gitDecoration.deletedResourceForeground"], ["#C74E39", "#AD0707", "#C74E39"], "panel"],
  ["conflict", ["gitDecoration.conflictingResourceForeground"], ["#E4676B", "#AD0707", "#C74E39"], "panel"],
  ["badge", ["activityBarBadge.background", "badge.background"], ["#007ACC", "#007ACC", "#000000"]],
  ["badgeFg", ["activityBarBadge.foreground", "badge.foreground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "badge"],
  // The count badges in views, such as the PROBLEMS list's.
  ["countBadgeBg", ["badge.background"], ["#4D4D4D", "#C4C4C4", "#000000"]],
  ["countBadgeFg", ["badge.foreground"], ["#FFFFFF", "#333333", "#FFFFFF"], "countBadgeBg"],
  ["button", ["button.background"], ["#0E639C", "#007ACC", "#000000"]],
  ["buttonFg", ["button.foreground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "button"],
  ["diffAdded", ["diffEditor.insertedLineBackground"], ["#9CCC6526", "#64BE3926", "#174126"]],
  ["diffRemoved", ["diffEditor.removedLineBackground"], ["#FF647426", "#F53D3D20", "#541C27"]],
  ["diffAddText", ["diffEditor.insertedTextBackground"], ["#9CCC654D", "#64BE3950", "#24673B"], "diffAdded"],
  ["diffRemoveText", ["diffEditor.removedTextBackground"], ["#FF64744D", "#F53D3D45", "#813142"], "diffRemoved"],
  ["gutterAdded", ["editorGutter.addedBackground"], ["#487E02", "#48985D", "#487E02"]],
  ["gutterModified", ["editorGutter.modifiedBackground"], ["#1B81A8", "#2090D3", "#1B81A8"]],
  ["gutterRemoved", ["editorGutter.deletedBackground"], ["#F14C4C", "#E51400", "#F14C4C"]],
  // Folding: the gutter's markers and the "…" after a folded line.
  ["foldControl", ["editorGutter.foldingControlForeground"], ["#C5C5C5", "#424242", "#FFFFFF"]],
  ["foldPlaceholder", ["editor.foldPlaceholderForeground"], ["#808080", "#808080", "#808080"]],
  // Breadcrumbs, under the tabs.
  ["breadcrumbBg", ["breadcrumb.background"], ["@bg", "@bg", "@bg"]],
  ["breadcrumbFg", ["breadcrumb.foreground"], ["#CCCCCCCC", "#616161CC", "#FFFFFFCC"], "breadcrumbBg"],
  ["breadcrumbFocusFg", ["breadcrumb.focusForeground"], ["#E0E0E0", "#4E4E4E", "#FFFFFF"], "breadcrumbBg"],
  ["breadcrumbActiveFg", ["breadcrumb.activeSelectionForeground"], ["#E0E0E0", "#4E4E4E", "#FFFFFF"], "breadcrumbBg"],
  // Symbol icons, in the outline, breadcrumbs and Go to Symbol.
  ["symbolFunction", ["symbolIcon.functionForeground", "symbolIcon.methodForeground"], ["#B180D7", "#652D90", "#B180D7"], "panel"],
  ["symbolClass", ["symbolIcon.classForeground", "symbolIcon.enumeratorForeground"], ["#EE9D28", "#D67E00", "#EE9D28"], "panel"],
  ["symbolVariable", ["symbolIcon.variableForeground", "symbolIcon.fieldForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "panel"],
  ["activityBar", ["activityBar.background"], ["#333333", "#2C2C2C", "#000000"]],
  ["activityBarFg", ["activityBar.foreground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "activityBar"],
  ["activityBarInactiveFg", ["activityBar.inactiveForeground"], ["#FFFFFF66", "#FFFFFF66", "#FFFFFF"], "activityBar"],
  ["activityBarActiveBorder", ["activityBar.activeBorder"], ["@activityBarFg", "@activityBarFg", "#F38518"], "activityBar"],
  ["statusBar", ["statusBar.background"], ["#007ACC", "#007ACC", "#000000"]],
  ["statusBarFg", ["statusBar.foreground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "statusBar"],
  ["remoteBg", ["statusBarItem.remoteBackground"], ["#16825D", "#16825D", "#000000"], "statusBar"],
  ["remoteFg", ["statusBarItem.remoteForeground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "remoteBg"],
  ["statusBarWarningBg", ["statusBarItem.warningBackground"], ["#7A6400", "#7A6400", "#7A6400"], "statusBar"],
  ["statusBarWarningFg", ["statusBarItem.warningForeground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "statusBarWarningBg"],
  ["statusBarErrorBg", ["statusBarItem.errorBackground"], ["#C72E0F", "#C72E0F", "#C72E0F"], "statusBar"],
  ["statusBarErrorFg", ["statusBarItem.errorForeground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "statusBarErrorBg"],
  // Problems: the squiggles and the PROBLEMS list.
  ["editorError", ["editorError.foreground"], ["#F14C4C", "#E51400", "#F48771"]],
  ["editorWarning", ["editorWarning.foreground"], ["#CCA700", "#BF8803", "#FFD370"]],
  ["editorInfo", ["editorInfo.foreground"], ["#3794FF", "#1A85FF", "#59A4F9"]],
  // Run and Debug (stage 7): the glyph margin, the stopped line, the
  // toolbar, the status bar while debugging and the DEBUG CONSOLE.
  ["breakpoint", ["debugIcon.breakpointForeground"], ["#E51400", "#E51400", "#E51400"]],
  ["breakpointDisabled", ["debugIcon.breakpointDisabledForeground"], ["#848484", "#848484", "#848484"]],
  ["breakpointUnverified", ["debugIcon.breakpointUnverifiedForeground"], ["#848484", "#848484", "#848484"]],
  ["stackFrame", ["debugIcon.breakpointCurrentStackframeForeground"], ["#FFCC00", "#BE8700", "#FFCC00"]],
  ["stackFrameOther", ["debugIcon.breakpointStackframeForeground"], ["#89D185", "#89D185", "#89D185"]],
  ["stackFrameBg", ["editor.stackFrameHighlightBackground"], ["#FFFF0033", "#FFFF6673", "#FFFF0033"]],
  ["focusedFrameBg", ["editor.focusedStackFrameHighlightBackground"], ["#7ABD7A4D", "#CEE7CE73", "#7ABD7A4D"]],
  ["debugToolBar", ["debugToolBar.background"], ["#333333", "#F3F3F3", "#000000"]],
  ["debugContinue", ["debugIcon.continueForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "debugToolBar"],
  ["debugPause", ["debugIcon.pauseForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "debugToolBar"],
  ["debugStepOver", ["debugIcon.stepOverForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "debugToolBar"],
  ["debugStepInto", ["debugIcon.stepIntoForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "debugToolBar"],
  ["debugStepOut", ["debugIcon.stepOutForeground"], ["#75BEFF", "#007ACC", "#75BEFF"], "debugToolBar"],
  ["debugRestart", ["debugIcon.restartForeground"], ["#89D185", "#388A34", "#89D185"], "debugToolBar"],
  ["debugStop", ["debugIcon.stopForeground"], ["#F48771", "#A1260D", "#F48771"], "debugToolBar"],
  ["debugStart", ["debugIcon.startForeground"], ["#89D185", "#388A34", "#89D185"], "panel"],
  ["statusBarDebugging", ["statusBar.debuggingBackground"], ["#CC6633", "#CC6633", "#BA592C"]],
  ["statusBarDebuggingFg", ["statusBar.debuggingForeground"], ["@statusBarFg", "@statusBarFg", "@statusBarFg"], "statusBarDebugging"],
  ["debugConsoleError", ["debugConsole.errorForeground"], ["@error", "@error", "@error"]],
  ["debugConsoleWarning", ["debugConsole.warningForeground"], ["@editorWarning", "@editorWarning", "#008000"]],
  ["debugConsoleInfo", ["debugConsole.infoForeground"], ["@editorInfo", "@editorInfo", "@fg"]],
  ["debugName", ["debugTokenExpression.name"], ["#C586C0", "#9B46B0", "#FFFFFF"], "panel"],
  ["debugValue", ["debugTokenExpression.value"], ["#CCCCCC99", "#6C6C6CCC", "#FFFFFF"], "panel"],
  ["debugString", ["debugTokenExpression.string"], ["#CE9178", "#A31515", "#F48771"], "panel"],
  ["debugNumber", ["debugTokenExpression.number"], ["#B5CEA8", "#098658", "#89D185"], "panel"],
  ["debugBoolean", ["debugTokenExpression.boolean"], ["#4E94CE", "#0000FF", "#75BDFE"], "panel"],
  // Document highlights (stage 13): occurrences of the symbol at the cursor; the light bulb.
  // High contrast themes draw borders there, which a terminal cannot: a tint instead.
  ["wordHighlightBg", ["editor.wordHighlightBackground"], ["#575757B8", "#57575740", "#FFFFFF33"]],
  ["wordHighlightStrongBg", ["editor.wordHighlightStrongBackground"], ["#004972B8", "#0E639C40", "#F3851866"]],
  ["wordHighlightTextBg", ["editor.wordHighlightTextBackground", "editor.wordHighlightBackground"], ["#575757B8", "#57575740", "#FFFFFF33"]],
  ["lightBulb", ["editorLightBulb.foreground"], ["#FFCC00", "#DDB100", "#FFCC00"]],
  ["lightBulbAutoFix", ["editorLightBulbAutoFix.foreground"], ["#75BEFF", "#007ACC", "#75BEFF"]],
  // The hover and the completion list.
  ["hoverBg", ["editorHoverWidget.background", "editorWidget.background"], ["#252526", "#F3F3F3", "#0C141F"]],
  ["hoverFg", ["editorHoverWidget.foreground", "editorWidget.foreground"], ["@fg", "@fg", "@fg"], "hoverBg"],
  ["hoverBorder", ["editorHoverWidget.border", "editorWidget.border"], ["#454545", "#C8C8C8", "#6FC3DF"], "hoverBg"],
  ["suggestBg", ["editorSuggestWidget.background", "editorWidget.background"], ["#252526", "#F3F3F3", "#0C141F"]],
  ["suggestFg", ["editorSuggestWidget.foreground", "editorWidget.foreground"], ["@fg", "@fg", "@fg"], "suggestBg"],
  ["suggestBorder", ["editorSuggestWidget.border", "editorWidget.border"], ["#454545", "#C8C8C8", "#6FC3DF"], "suggestBg"],
  ["suggestSelectedBg", ["editorSuggestWidget.selectedBackground", "quickInputList.focusBackground", "list.activeSelectionBackground"], ["#04395E", "#0060C0", "#0F4A85"], "suggestBg"],
  ["suggestSelectedFg", ["editorSuggestWidget.selectedForeground", "quickInputList.focusForeground", "list.activeSelectionForeground"], ["#FFFFFF", "#FFFFFF", "#FFFFFF"], "suggestSelectedBg"],
  ["suggestHighlight", ["editorSuggestWidget.highlightForeground", "list.highlightForeground"], ["#2AAAFF", "#0066BF", "#F38518"], "suggestBg"],
  // The active parameter of signature help.
  ["hoverHighlight", ["editorHoverWidget.highlightForeground", "list.highlightForeground"], ["#2AAAFF", "#0066BF", "#F38518"], "hoverBg"],
  // The Markdown preview.
  ["textLink", ["textLink.foreground"], ["#3794FF", "#006AB1", "#21A6FF"]],
  ["textLinkActive", ["textLink.activeForeground"], ["#3794FF", "#006AB1", "#21A6FF"]],
  ["textBlockQuoteBg", ["textBlockQuote.background"], ["#222222", "#F2F2F2", "@bg"]],
  ["textBlockQuoteBorder", ["textBlockQuote.border"], ["#007ACC80", "#007ACC80", "#FFFFFF"]],
  ["textCodeBlockBg", ["textCodeBlock.background"], ["#0A0A0A66", "#DCDCDC66", "#000000"]],
  ["textPreformatFg", ["textPreformat.foreground"], ["#D7BA7D", "#A31515", "#FFFFFF"]],
  ["textPreformatBg", ["textPreformat.background"], ["#FFFFFF1A", "#0000001A", "#FFFFFF1A"]],
  ["textSeparator", ["textSeparator.foreground"], ["#FFFFFF2E", "#0000002E", "#FFFFFF"]],
  // The panel: PROBLEMS and TERMINAL.
  ["panelBg", ["panel.background"], ["@bg", "@bg", "@bg"]],
  ["panelBorder", ["panel.border", "contrastBorder"], ["#80808059", "#80808059", "#6FC3DF"], "panelBg"],
  ["panelTitleActive", ["panelTitle.activeForeground"], ["#E7E7E7", "#424242", "#FFFFFF"], "panelBg"],
  ["panelTitleInactive", ["panelTitle.inactiveForeground"], ["#E7E7E799", "#42424275", "#FFFFFF"], "panelBg"],
  ["panelTitleBorder", ["panelTitle.activeBorder"], ["@panelTitleActive", "@panelTitleActive", "#F38518"], "panelBg"],
  ["terminalBg", ["terminal.background"], ["@panelBg", "@panelBg", "@panelBg"]],
  ["terminalFg", ["terminal.foreground"], ["#CCCCCC", "#333333", "#FFFFFF"], "terminalBg"],
  ["terminalCursor", ["terminalCursor.foreground"], ["@terminalFg", "@terminalFg", "@terminalFg"], "terminalBg"],
  // VS Code's terminal.ansiBlack to terminal.ansiBrightWhite.
  ["ansiBlack", ["terminal.ansiBlack"], ["#000000", "#000000", "#000000"], "terminalBg"],
  ["ansiRed", ["terminal.ansiRed"], ["#CD3131", "#CD3131", "#CD0000"], "terminalBg"],
  ["ansiGreen", ["terminal.ansiGreen"], ["#0DBC79", "#107C10", "#00CD00"], "terminalBg"],
  ["ansiYellow", ["terminal.ansiYellow"], ["#E5E510", "#949800", "#CDCD00"], "terminalBg"],
  ["ansiBlue", ["terminal.ansiBlue"], ["#2472C8", "#0451A5", "#0000EE"], "terminalBg"],
  ["ansiMagenta", ["terminal.ansiMagenta"], ["#BC3FBC", "#BC05BC", "#CD00CD"], "terminalBg"],
  ["ansiCyan", ["terminal.ansiCyan"], ["#11A8CD", "#0598BC", "#00CDCD"], "terminalBg"],
  ["ansiWhite", ["terminal.ansiWhite"], ["#E5E5E5", "#555555", "#E5E5E5"], "terminalBg"],
  ["ansiBrightBlack", ["terminal.ansiBrightBlack"], ["#666666", "#666666", "#7F7F7F"], "terminalBg"],
  ["ansiBrightRed", ["terminal.ansiBrightRed"], ["#F14C4C", "#CD3131", "#FF0000"], "terminalBg"],
  ["ansiBrightGreen", ["terminal.ansiBrightGreen"], ["#23D18B", "#14CE14", "#00FF00"], "terminalBg"],
  ["ansiBrightYellow", ["terminal.ansiBrightYellow"], ["#F5F543", "#B5BA00", "#FFFF00"], "terminalBg"],
  ["ansiBrightBlue", ["terminal.ansiBrightBlue"], ["#3B8EEA", "#0451A5", "#5C5CFF"], "terminalBg"],
  ["ansiBrightMagenta", ["terminal.ansiBrightMagenta"], ["#D670D6", "#BC05BC", "#FF00FF"], "terminalBg"],
  ["ansiBrightCyan", ["terminal.ansiBrightCyan"], ["#29B8DB", "#0598BC", "#00FFFF"], "terminalBg"],
  ["ansiBrightWhite", ["terminal.ansiBrightWhite"], ["#E5E5E5", "#A5A5A5", "#FFFFFF"], "terminalBg"],
] as const satisfies readonly (readonly [string, readonly string[], readonly [string, string, string], string?])[]

/** The terminal's 16 colors, in ANSI order. */
export const ANSI_FIELDS = [
  "ansiBlack",
  "ansiRed",
  "ansiGreen",
  "ansiYellow",
  "ansiBlue",
  "ansiMagenta",
  "ansiCyan",
  "ansiWhite",
  "ansiBrightBlack",
  "ansiBrightRed",
  "ansiBrightGreen",
  "ansiBrightYellow",
  "ansiBrightBlue",
  "ansiBrightMagenta",
  "ansiBrightCyan",
  "ansiBrightWhite",
] as const

export type ThemeField = (typeof FIELDS)[number][0] | "inputFocused" | "errorBg" | "warningBg" | "infoBg"
export type ThemeColors = Record<ThemeField, string>

/** Colors in a user's `colors` object with the prefix `vstui.`. Each
 * entry names the surface behind it for alpha blending, backgrounds first. */
const workspaceBases = {
  "chat.background": "bg",
  accent: "chat.background",
  border: "chat.background",
  glass: "chat.background",
  "sidebar.background": "panel",
  "sidebar.icon": "sidebar.background",
  "sidebar.activeIcon": "sidebar.background",
  "sidebar.hoverBackground": "sidebar.background",
  "sidebar.hoverIcon": "sidebar.hoverBackground",
  "sidebar.badge": "sidebar.background",
  "header.background": "chat.background",
  "header.foreground": "header.background",
  "header.branch": "header.background",
  "header.running": "header.background",
  "header.usage": "header.background",
  "header.refresh": "header.background",
  "chat.foreground": "chat.background",
  "chat.agent": "chat.background",
  "chat.tool": "chat.background",
  "chat.context": "chat.background",
  "chat.note": "chat.background",
  "chat.error": "chat.background",
  "chat.userBackground": "treeSelected",
  "chat.userForeground": "chat.userBackground",
  "chat.mark": "chat.background",
  "composer.background": "composer",
  "composer.foreground": "composer.background",
  "composer.placeholder": "composer.background",
  "composer.provider": "composer.background",
  "composer.context": "composer.background",
  "composer.send": "composer.background",
  "composer.stop": "composer.background",
  "git.background": "panel",
  "git.foreground": "git.background",
  "git.border": "git.background",
  "git.header": "git.background",
  "git.branch": "git.background",
  "git.selectionBackground": "treeSelectedFocused",
  "git.selectionForeground": "git.selectionBackground",
  "git.buttonBackground": "treeSelected",
  "git.buttonForeground": "git.buttonBackground",
  "git.inputBackground": "input",
  "git.inputForeground": "git.inputBackground",
  "git.placeholder": "git.inputBackground",
} as const

export type WorkspaceColor = keyof typeof workspaceBases
export const WORKSPACE_COLORS = Object.keys(workspaceBases) as WorkspaceColor[]
type WorkspaceColors = Partial<Record<WorkspaceColor, string>>

// Workspace surfaces have their own palette. Opening the editor keeps the
// original Modern theme, including the terminal and syntax colors.
const modernWorkspace: Partial<Record<WorkspaceColor, [dark: string, light: string]>> = {
  border: ["#41434d", "#d8dbe2"],
  "sidebar.background": ["#121318", "#eeeff3"],
  "sidebar.icon": ["#a4a6b3", "#686a79"],
  "sidebar.hoverBackground": ["#2b2d36", "#e1e3eb"],
  "sidebar.hoverIcon": ["#f4f5fa", "#232431"],
  "header.background": ["#1d1e25", "#f5f6f9"],
  "header.foreground": ["#f1f1f6", "#222331"],
  "header.branch": ["#a4a7b6", "#626675"],
  "chat.background": ["#191a20", "#fcfcfe"],
  "chat.foreground": ["#e2e3eb", "#282b38"],
  "chat.userBackground": ["#3d2e2c", "#ffebe2"],
  "chat.userForeground": ["#ffede5", "#542d22"],
  "chat.tool": ["#a7aec9", "#555d7c"],
  "composer.background": ["#262830", "#f0f1f6"],
  "composer.foreground": ["#f5f5f9", "#262734"],
  "composer.placeholder": ["#a6a8b7", "#626675"],
  "composer.provider": ["#dfe0e9", "#414352"],
  "git.background": ["#1e1f26", "#f4f5f9"],
  "git.header": ["#f1f1f6", "#20212d"],
  "git.branch": ["#b2b5c4", "#626675"],
  "git.border": ["#353741", "#dcdee6"],
  "git.selectionBackground": ["#373a47", "#dfe2ed"],
  "git.selectionForeground": ["#fafaff", "#1e202b"],
  "git.buttonBackground": ["#ffab8d", "#aa4024"],
  "git.buttonForeground": ["#291b16", "#ffffff"],
  "git.inputBackground": ["#2a2c35", "#ffffff"],
  "git.inputForeground": ["#f5f5f9", "#262734"],
  "git.placeholder": ["#a6a8b7", "#626675"],
}

function modernColors(info: ThemeInfo): Record<string, string> {
  const type = info.uiTheme === "vs" ? "light" : "dark"
  if (info.path !== modernTheme(type).path) return {}
  return Object.fromEntries(Object.entries(modernWorkspace).map(([key, pair]) => ["vstui." + key, pair[type === "light" ? 1 : 0]]))
}

function workspaceColors(source: Record<string, string>, colors: ThemeColors, type: ThemeType): WorkspaceColors {
  const result: WorkspaceColors = {}
  const bases: Record<string, string> = { ...colors, composer: type === "dark" ? colors.input : colors.panel }
  for (const key of WORKSPACE_COLORS) {
    const base = bases[workspaceBases[key]]!
    const value = source["vstui." + key]
    // A completely transparent reflection opts out of the material entirely.
    if (key === "glass" && value && rgba(value)?.[3] === 0) continue
    const color = value && opaque(value, base)
    if (color) result[key] = color
    bases[key] = color || base
  }
  return result
}

/** Which TextMate scopes each highlight name of the server takes, most
 * specific first; `function.method` falls back to `function`. */
const CAPTURE_SCOPES: Record<string, string[]> = {
  attribute: ["entity.other.attribute-name"],
  comment: ["comment"],
  constant: ["variable.other.constant"],
  "constant.builtin": ["constant.language"],
  constructor: ["entity.name.type.class", "entity.name.type"],
  escape: ["constant.character.escape"],
  function: ["entity.name.function"],
  "function.builtin": ["support.function"],
  "function.macro": ["entity.name.function.macro", "entity.name.function"],
  "function.method": ["entity.name.function.member", "entity.name.function"],
  keyword: ["keyword"],
  label: ["entity.name.label"],
  // The Markdown preview's headings.
  "markup.heading": ["markup.heading"],
  module: ["entity.name.namespace"],
  number: ["constant.numeric"],
  operator: ["keyword.operator"],
  property: ["variable.other.property", "variable"],
  punctuation: ["punctuation"],
  string: ["string"],
  "string.special": ["string.regexp"],
  tag: ["entity.name.tag"],
  type: ["entity.name.type"],
  "type.builtin": ["support.type.primitive", "entity.name.type"],
  variable: ["variable"],
  "variable.builtin": ["variable.language"],
  "variable.parameter": ["variable.parameter", "variable"],
}

export type LoadedTheme = {
  type: ThemeType
  colors: ThemeColors
  workspace: WorkspaceColors
  appearance: Partial<Appearance>
  icons: ThemeIcons
  rules: TokenRule[]
  /** The style of a highlight name such as `function.method`. */
  syntax: (capture: string) => TokenStyle
  /** Files that could not be read; the theme still loads. */
  errors: string[]
}

const THEMES_DIR = join(import.meta.dir, "..", "themes")

const BUILTIN: ThemeInfo[] = [
  { id: "Default Dark Modern", label: "Dark Modern", uiTheme: "vs-dark", path: join(THEMES_DIR, "dark_modern.json") },
  { id: "Default Light Modern", label: "Light Modern", uiTheme: "vs", path: join(THEMES_DIR, "light_modern.json") },
  { id: "Default Dark+", label: "Dark+", uiTheme: "vs-dark", path: join(THEMES_DIR, "dark_plus.json") },
  { id: "Default Light+", label: "Light+", uiTheme: "vs", path: join(THEMES_DIR, "light_plus.json") },
  { id: "Visual Studio Dark", label: "Dark (Visual Studio)", uiTheme: "vs-dark", path: join(THEMES_DIR, "dark_vs.json") },
  { id: "Visual Studio Light", label: "Light (Visual Studio)", uiTheme: "vs", path: join(THEMES_DIR, "light_vs.json") },
  { id: "Default High Contrast", label: "Dark High Contrast", uiTheme: "hc-black", path: join(THEMES_DIR, "hc_black.json") },
]

export function builtinThemes(): ThemeInfo[] {
  return BUILTIN
}

/** Only the two Modern bases and local JSON themes appear in the chat picker.
 * Legacy and extension themes remain available by their setting names. */
export function workspaceThemes(users: ThemeInfo[]): ThemeInfo[] {
  return [modernTheme("dark"), modernTheme("light"), ...users]
}

function modernTheme(type: ThemeType): ThemeInfo {
  return type === "light" ? BUILTIN[1]! : BUILTIN[0]!
}

type UserDefinition = {
  colors: Record<string, string>
  rules: TokenRule[]
  appearance: Partial<Appearance>
  icons: ThemeIcons
  errors: string[]
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Bad fields inherit from the base. A missing name or type makes the
 * theme unusable so that file is skipped by discovery. */
export function userTheme(path: string, value: unknown): ThemeInfo & { user: true } {
  if (!object(value)) throw new Error(t("expected {0}", "JSON object"))
  const name = typeof value.name === "string" ? value.name.trim() : ""
  if (!name || /[\u0000-\u001f\u007f-\u009f]/.test(name)) throw new Error(t("expected {0}", "name"))
  if (value.type !== "light" && value.type !== "dark") throw new Error(t("expected {0}", 'type "light" | "dark"'))
  const errors: string[] = []
  const invalid = (key: string) => errors.push(t("unexpected {0}", key))
  if (value.include !== undefined) invalid("include")
  const colors: Record<string, string> = Object.create(null)
  if (object(value.colors)) {
    for (const [id, color] of Object.entries(value.colors)) {
      if (typeof color !== "string" || !rgba(color) || (id.startsWith("vstui.") && !Object.hasOwn(workspaceBases, id.slice(6)))) {
        invalid("colors." + id)
        continue
      }
      colors[id] = color
    }
  } else if (value.colors !== undefined) invalid("colors")
  const rules: TokenRule[] = []
  if (Array.isArray(value.tokenColors)) {
    value.tokenColors.forEach((entry, i) => {
      const [rule] = tokenRule(entry)
      const scope = object(entry) ? entry.scope : undefined
      const validScope = scope === undefined || typeof scope === "string"
        || (Array.isArray(scope) && scope.length > 0 && scope.every((s) => typeof s === "string"))
      if (!rule || !validScope || (rule.foreground === undefined && rule.fontStyle === undefined)
        || (rule.foreground !== undefined && !rgba(rule.foreground))) {
        invalid(`tokenColors[${i}]`)
        return
      }
      rules.push(rule)
    })
  } else if (value.tokenColors !== undefined) invalid("tokenColors")
  const appearance = value.appearance === undefined ? {} : parseAppearance(value.appearance, (key) => invalid(key ? "appearance." + key : "appearance"))
  const icons = value.icons === undefined ? {} : parseIcons(value.icons, (key) => invalid(key ? "icons." + key : "icons"))
  return {
    user: true, path, id: name, label: name, uiTheme: value.type === "light" ? "vs" : "vs-dark",
    definition: { colors, rules, appearance, icons, errors },
  }
}

/** A fresh, editable JSON definition containing only accepted local fields.
 * Built-in and extension files never contribute paths or inline includes. */
export function themeTemplate(info: ThemeInfo) {
  const base = { name: info.label, type: info.uiTheme === "vs" ? "light" : "dark" }
  if (!info.user) return { ...base, colors: modernColors(info), icons: {} as ThemeIcons }
  const { colors, rules, appearance, icons } = info.definition
  const tokenColors = rules.map(({ scopes, foreground, fontStyle }) => ({
    scope: [...scopes], settings: { foreground, fontStyle },
  }))
  return {
    ...base, colors: { ...colors }, appearance: structuredClone(appearance), icons: structuredClone(icons),
    ...(tokenColors.length ? { tokenColors } : {}),
  }
}

/** Read the regular JSON files in the themes folder beside the user's
 * settings. Discovery never follows links or paths supplied by a theme. */
export function userThemes(settingsPath: string): { themes: ThemeInfo[]; errors: string[] } {
  const themes: ThemeInfo[] = []
  const errors: string[] = []
  if (!settingsPath) return { themes, errors }
  const folder = join(dirname(settingsPath), "themes")
  const names = new Set(BUILTIN.flatMap((info) => [info.id, info.label]))
  const message = (e: unknown) => e instanceof Error ? e.message : String(e)
  try {
    const dir = lstatSync(folder, { throwIfNoEntry: false })
    if (!dir) return { themes, errors }
    if (!dir.isDirectory()) throw new Error(t("expected {0}", "directory"))
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((f) => f.isFile() && /\.json$/i.test(f.name))
      .map((f) => f.name).sort()
    for (const file of files) {
      const path = join(folder, file)
      try {
        const theme = userTheme(path, parseJsonc(readFileSync(path, "utf8")))
        if (names.has(theme.id)) throw new Error(t("expected {0}", `unique name (${theme.id})`))
        names.add(theme.id)
        themes.push(theme)
        for (const error of theme.definition.errors) errors.push(`${file}: ${error}`)
      } catch (e) {
        errors.push(`${file}: ${message(e)}`)
      }
    }
  } catch (e) {
    errors.push(`${folder}: ${message(e)}`)
  }
  return { themes, errors }
}

/** Themes that enabled extensions contribute (`contributes.themes`). A path
 * outside the extension's folder is left out. */
export function extensionThemes(extensions: ExtensionInfo[]): ThemeInfo[] {
  return extensions
    .filter((e) => e.enabled)
    .flatMap((e) =>
      e.themes.flatMap((raw) => {
        const t = raw as { id?: unknown; label?: unknown; uiTheme?: unknown; path?: unknown }
        if (typeof t.label !== "string" || typeof t.path !== "string") return []
        const path = resolve(e.path, t.path)
        if (!inside(e.path, path)) return []
        const id = typeof t.id === "string" ? t.id : t.label
        return [{ id, label: t.label, uiTheme: typeof t.uiTheme === "string" ? t.uiTheme : "vs-dark", path, extension: e.displayName || e.id, root: e.path }]
      }),
    )
}

/** The theme a `workbench.colorTheme` value names: its id or its label. */
export function findTheme(name: string, extensions: ThemeInfo[]): ThemeInfo | undefined {
  const all = [...BUILTIN, ...extensions]
  return all.find((t) => t.id === name) ?? all.find((t) => t.label === name)
}

/** The built-in theme for a name that is no installed theme, by its family:
 * a "High Contrast" name (not a light one: vstui has no HC Light) gets Dark
 * High Contrast, a "Light" name Light Modern, any other Dark Modern. */
export function fallbackTheme(name: string): ThemeInfo {
  const label = /light/i.test(name) ? "Light Modern" : /high contrast/i.test(name) ? "Dark High Contrast" : "Dark Modern"
  return BUILTIN.find((t) => t.label === label)!
}

/** What `workbench.colorTheme` gets for a theme: the label of a built-in
 * one, VS Code's id of an extension's. */
export function themeSettingName(info: ThemeInfo): string {
  return info.extension ? info.id : info.label
}

/** What `workbench.colorTheme` gets in a file: in `.vscode/settings.json`
 * VS Code's id, so VS Code still knows the theme. */
export function themeSettingValue(info: ThemeInfo, vscodeFile: boolean): string {
  return vscodeFile ? info.id : themeSettingName(info)
}

/** The group a built-in theme is listed in, as VS Code's theme picker names it. */
function groupName(type: ThemeType): string {
  switch (type) {
    case "dark":
      return t("dark themes")
    case "light":
      return t("light themes")
    case "hc":
      return t("high contrast themes")
  }
}

/** Themes as picker items: the id is the setting's value. Theme names stay
 * as their makers wrote them. */
export function themeItems(themes: ThemeInfo[]): PickerItem[] {
  return themes.map((info) => ({ id: themeSettingName(info), label: info.label, labelMatches: [], detail: info.extension ?? groupName(themeType(info.uiTheme)) }))
}

/** Whether `path` is in the folder `root`. */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function themeType(uiTheme: string): ThemeType {
  if (uiTheme.startsWith("hc")) return uiTheme === "hc-light" ? "light" : "hc"
  return uiTheme === "vs" ? "light" : "dark"
}

/** `root`: the folder the files must be in, for an extension's theme. */
type Raw = { colors: Record<string, string>; rules: TokenRule[]; errors: string[]; root?: string }

/** Reads a theme file, unless it is outside `raw.root`; `written` is
 * the path as the theme gives it. */
function readJson(path: string, raw: Raw, written = path): unknown {
  if (raw.root && !inside(raw.root, path)) {
    raw.errors.push(t("\"{0}\" is outside the extension's folder", written))
    return undefined
  }
  try {
    return parseJsonc(readFileSync(path, "utf8"))
  } catch (e) {
    raw.errors.push(`${path}: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
}

/** Reads a theme file and its includes, parents first. */
function readRaw(path: string, seen: Set<string>, raw: Raw, written = path): void {
  if (seen.has(path) || seen.size > 10) return
  seen.add(path)
  const json = readJson(path, raw, written) as { include?: unknown; colors?: unknown; tokenColors?: unknown; settings?: unknown } | undefined
  if (!json || typeof json !== "object") return
  if (typeof json.include === "string") readRaw(resolve(dirname(path), json.include), seen, raw, json.include)
  if (json.colors && typeof json.colors === "object") {
    for (const [id, value] of Object.entries(json.colors)) if (typeof value === "string") raw.colors[id] = value
  }
  // tokenColors may be a file of its own; old themes call them `settings`.
  let tokens = json.tokenColors ?? json.settings
  if (typeof tokens === "string") {
    const file = readJson(resolve(dirname(path), tokens), raw, tokens) as { tokenColors?: unknown; settings?: unknown } | undefined
    tokens = file?.tokenColors ?? file?.settings
  }
  if (Array.isArray(tokens)) raw.rules.push(...tokens.flatMap(tokenRule))
}

function tokenRule(entry: unknown): TokenRule[] {
  const e = entry as { scope?: unknown; settings?: { foreground?: unknown; fontStyle?: unknown } }
  if (!e?.settings) return []
  const scope = e.scope ?? ""
  const scopes = (Array.isArray(scope) ? scope : [scope]).flatMap((s) => (typeof s === "string" ? s.split(",") : [])).map((s) => s.trim())
  const foreground = typeof e.settings.foreground === "string" ? e.settings.foreground : undefined
  const fontStyle = typeof e.settings.fontStyle === "string" ? e.settings.fontStyle : undefined
  return [{ scopes, foreground, fontStyle }]
}

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` as numbers 0..255; null when not a color. */
function rgba(hex: string): [number, number, number, number] | null {
  const m = /^#([0-9a-f]{3,8})$/i.exec(hex.trim())
  if (!m || ![3, 4, 6, 8].includes(m[1]!.length)) return null
  const h = m[1]!.length <= 4 ? [...m[1]!].map((c) => c + c).join("") : m[1]!
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
  return [n(0), n(2), n(4), h.length === 8 ? n(6) : 255]
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`

/** A color as `#rrggbb`, blended over `base` when it has alpha. */
function opaque(color: string, base: string): string | null {
  const c = rgba(color)
  if (!c) return null
  const b = rgba(base) ?? [0, 0, 0, 255]
  const a = c[3] / 255
  return hex(c[0] * a + b[0] * (1 - a), c[1] * a + b[1] * (1 - a), c[2] * a + b[2] * (1 - a))
}

/** `a` moved `t` of the way to `b`. */
function mix(a: string, b: string, t: number): string {
  const x = rgba(a) ?? [0, 0, 0, 255]
  const y = rgba(b) ?? [0, 0, 0, 255]
  return hex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t)
}

function resolveColors(colors: Record<string, string>, type: ThemeType): ThemeColors {
  const out = {} as ThemeColors
  const slot = type === "dark" ? 0 : type === "light" ? 1 : 2
  for (const field of FIELDS) {
    const [name, ids, defaults] = field
    const over = out[(field[3] ?? "bg") as ThemeField] ?? "#000000"
    const set = ids.map((id) => colors[id]).find((v) => v !== undefined && rgba(v) !== null)
    const fallback = defaults[slot]
    const value = set ?? (fallback.startsWith("@") ? out[fallback.slice(1) as ThemeField] : fallback)
    out[name] = value ? (opaque(value, over) ?? "") : ""
  }
  // VS Code has no color for a focused input: a little toward the text.
  out.inputFocused = mix(out.input, out.fg, 0.08)
  // Text with a problem gets a fill under its underline, since a terminal
  // may not draw a colored underline: a little of the problem's color.
  out.errorBg = mix(out.bg, out.editorError, 0.2)
  out.warningBg = mix(out.bg, out.editorWarning, 0.2)
  out.infoBg = mix(out.bg, out.editorInfo, 0.2)
  return out
}

/** How well a rule's scope selector matches a scope: its number of parts,
 * 0 when it does not. A selector with parent scopes never matches: vstui
 * knows only one scope of a token. */
function score(selector: string, scope: string): number {
  if (!selector || /\s/.test(selector)) return 0
  return scope === selector || scope.startsWith(`${selector}.`) ? selector.split(".").length : 0
}

/** The style of a token: for the first of `scopes` that a rule matches,
 * the most specific rule's foreground (a later rule wins a tie), and the
 * same for its font style. */
export function tokenStyle(scopes: string[], rules: TokenRule[]): TokenStyle {
  const best = (scope: string, has: (r: TokenRule) => boolean): TokenRule | undefined => {
    let found: TokenRule | undefined
    let top = 0
    for (const r of rules) {
      if (!has(r)) continue
      const s = Math.max(0, ...r.scopes.map((sel) => score(sel, scope)))
      if (s > 0 && s >= top) {
        top = s
        found = r
      }
    }
    return found
  }
  for (const scope of scopes) {
    const fg = best(scope, (r) => r.foreground !== undefined)
    const font = best(scope, (r) => r.fontStyle !== undefined)
    if (!fg && !font) continue
    const style = font?.fontStyle ?? ""
    return { foreground: fg?.foreground, bold: style.includes("bold"), italic: style.includes("italic"), underline: style.includes("underline") }
  }
  return { foreground: undefined, bold: false, italic: false, underline: false }
}

/** Reads a theme with its includes. Colors it lacks take VS Code's
 * defaults for its type; a file that cannot be read leaves them all. */
export function loadTheme(info: ThemeInfo): LoadedTheme {
  const type = themeType(info.uiTheme)
  const raw: Raw = { colors: {}, rules: [], errors: [], root: info.root }
  if (info.user) {
    // Only the bundled base can include other files. A user definition is
    // the validated snapshot that was listed when the picker opened.
    readRaw(modernTheme(type).path, new Set(), raw)
    Object.assign(raw.colors, info.definition.colors)
    raw.rules = raw.rules.concat(info.definition.rules)
    raw.errors = raw.errors.concat(info.definition.errors)
  } else {
    readRaw(info.path, new Set(), raw)
  }
  const colors = resolveColors(raw.colors, type)
  // A rule without a scope sets the default text color of old themes.
  // The last one wins: an including theme's rules come after its parent's.
  const global = raw.rules.findLast((r) => r.scopes.every((s) => !s) && r.foreground)
  const fg = global?.foreground && !raw.colors["editor.foreground"] ? (opaque(global.foreground, colors.bg) ?? colors.fg) : colors.fg
  colors.fg = fg
  const cache = new Map<string, TokenStyle>()
  const syntax = (capture: string): TokenStyle => {
    let style = cache.get(capture)
    if (style) return style
    style = { foreground: fg, bold: false, italic: false, underline: false }
    for (let name = capture; name; name = name.slice(0, Math.max(0, name.lastIndexOf(".")))) {
      const scopes = CAPTURE_SCOPES[name]
      if (!scopes) continue
      const found = tokenStyle(scopes, raw.rules)
      if (found.foreground === undefined && !found.bold && !found.italic && !found.underline) continue
      style = { ...found, foreground: found.foreground ? (opaque(found.foreground, colors.bg) ?? fg) : fg }
      break
    }
    cache.set(capture, style)
    return style
  }
  const workspace = workspaceColors({ ...modernColors(info), ...raw.colors }, colors, type)
  const appearance = info.user ? info.definition.appearance : {}
  const icons = info.user ? info.definition.icons : {}
  return { type, colors, workspace, appearance, icons, rules: raw.rules, syntax, errors: raw.errors }
}
