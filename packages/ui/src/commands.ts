// The command registry: every built-in command by its VS Code id, with its
// title, default keys, `when` clause and the action it runs. The palette,
// key handling (keybindings.ts), extensions' `executeCommand` and
// keybindings.json all use it.

import type { FoldingCommand, MotionKind } from "@vstui/protocol"
import type { DiffCommand } from "./diff-editor"
import { DEBUG_COMMANDS } from "./debug-commands"
import { fuzzyMatch } from "./fuzzy"
import { currentLocale, t, translate } from "./l10n"
import type { BreadcrumbsCommand, EditorAction, GlobalAction, LanguageCommand, MarkdownCommand, OutlineCommand, TerminalCommand } from "./keymap"
import type { PickerItem } from "./picker"
import type { SnippetCommand } from "./snippets-ui"
import type { TaskCommand } from "./tasks-ui"
import { evaluate, parseWhen, TEXT_EDITOR, type When } from "./when"

export type Action = GlobalAction | EditorAction

/** A default key: a key string, or one with its own `when` clause. */
export type DefaultKey = string | { key: string; when: string }

export type CommandSpec = {
  /** VS Code's id, or `vstui.*` for commands VS Code does not have. */
  id: string
  /** The palette title in English, as "Category: Name"; the palette shows
   * it translated (see `localTitle`). Commands without one, such as cursor
   * moves, are not listed. */
  title?: string
  keys?: DefaultKey[]
  /** When the default keys apply. */
  when?: string
  /** Other names the palette finds the command by. */
  aliases?: string[]
  /** When the palette lists the command, as VS Code's `menus.commandPalette`
   * entry for it and its precondition (the palette leaves out disabled
   * commands); always without one. `"false"` keeps it out of the palette
   * for good: its keys and `executeCommand` still run it. */
  palette?: string
  action: Action
}

/** A command the palette lists, with its title in the display language
 * and in English when that differs. Extension commands come with their own
 * ids, and `when` the palette lists them (always without one). */
export type Command = { id: string; title: string; english?: string; aliases?: string[]; when?: When; action: Action }

/** What the palette lists commands by, besides their titles: the context
 * keys as they were before it opened (VS Code evaluates against the part
 * under the quick input, such as the active editor), and the commands run
 * from it, most recent first. */
export type PaletteState = { context: (key: string) => unknown; recent: readonly string[] }

type EditorCommandType =
  | "undo"
  | "redo"
  | "selectAll"
  | "addCursorAbove"
  | "addCursorBelow"
  | "backspace"
  | "deleteForward"
  | "deleteWordLeft"
  | "deleteWordRight"
  | "insertLineAfter"
  | "insertLineBefore"
  | "tab"
  | "collapseCursors"
const editor = (type: EditorCommandType): EditorAction => ({ kind: "command", command: { type } })
const move = (motion: MotionKind, extend: boolean): EditorAction => ({ kind: "command", command: { type: "move", motion, extend } })

const TEXT = "editorTextFocus"
/** An editor action that edits, with `EditorContextKeys.writable` as its precondition. */
const WRITABLE_EDITOR = `${TEXT_EDITOR} && !editorReadonly`
const ACTION_EDITOR = `${WRITABLE_EDITOR} && editorHasCodeActionsProvider`
const language = (command: LanguageCommand): GlobalAction => ({ kind: "language", command })
const terminal = (command: TerminalCommand): GlobalAction => ({ kind: "terminal", command })
const tasks = (command: TaskCommand): GlobalAction => ({ kind: "tasks", command })
const snippets = (command: SnippetCommand): GlobalAction => ({ kind: "snippets", command })
const diff = (command: DiffCommand): GlobalAction => ({ kind: "diff", command })
const markdown = (command: MarkdownCommand): GlobalAction => ({ kind: "markdown", command })
const outline = (command: OutlineCommand): GlobalAction => ({ kind: "outline", command })
const breadcrumbs = (command: BreadcrumbsCommand): GlobalAction => ({ kind: "breadcrumbs", command })
const BREADCRUMBS = "breadcrumbsPossible && breadcrumbsVisible"
const MARKDOWN_EDITOR = "editorLangId == markdown"
const MARKDOWN_PREVIEW = "activeWebviewPanelId == 'markdown.preview'"
const fold = (command: FoldingCommand): EditorAction => ({ kind: "command", command: { type: "folding", command } })
/** VS Code's folding actions: their keys and their palette entries need `editor.folding`. */
const FOLDING_KEYS = `${TEXT} && foldingEnabled`
const FOLDING_EDITOR = `${TEXT_EDITOR} && foldingEnabled`
const folding = (id: string, title: string, command: FoldingCommand, keys: string[]): CommandSpec => ({
  id,
  title,
  keys,
  when: FOLDING_KEYS,
  palette: FOLDING_EDITOR,
  action: fold(command),
})
/** Snippet mode's keys; the open completion list takes its keys first. */
const SNIPPET_MODE = "editorTextFocus && inSnippetMode && !suggestWidgetVisible"

/** VS Code's cursor commands: `cursorLeft`, and `cursorLeftSelect` with Shift. */
function cursor(id: string, motion: MotionKind, keys: string[]): CommandSpec[] {
  return [
    { id, keys, when: TEXT, action: move(motion, false) },
    { id: `${id}Select`, keys: keys.map((k) => `shift+${k}`), when: TEXT, action: move(motion, true) },
  ]
}

export const COMMANDS: CommandSpec[] = [
  { id: "workbench.action.quickOpen", title: "Go to File", keys: ["ctrl+p"], action: { kind: "quickOpen" } },
  { id: "workbench.action.showCommands", title: "Show All Commands", keys: ["ctrl+shift+p", "f1"], action: { kind: "commandPalette" } },
  { id: "workbench.action.clearCommandHistory", title: "Clear Command History", action: { kind: "clearCommandHistory" } },
  { id: "workbench.action.files.save", title: "File: Save", keys: ["ctrl+s"], action: { kind: "save" } },
  { id: "workbench.action.files.saveAll", title: "File: Save All", action: { kind: "saveAll" } },
  { id: "workbench.action.closeActiveEditor", title: "View: Close Editor", keys: ["ctrl+w"], action: { kind: "closeTab" } },
  { id: "workbench.action.nextEditor", title: "View: Next Editor", keys: ["ctrl+pagedown"], action: { kind: "nextTab" } },
  { id: "workbench.action.previousEditor", title: "View: Previous Editor", keys: ["ctrl+pageup"], action: { kind: "prevTab" } },
  { id: "workbench.action.toggleSidebarVisibility", title: "View: Toggle Sidebar", keys: ["ctrl+b"], action: { kind: "toggleSidebar" } },
  // Ctrl+E goes back and forth between the editor and the sidebar.
  {
    id: "workbench.action.focusSideBar",
    title: "View: Focus into Primary Side Bar",
    keys: ["ctrl+0", { key: "ctrl+e", when: "!sideBarFocus" }],
    action: { kind: "focusSideBar" },
  },
  {
    id: "workbench.action.focusActiveEditorGroup",
    title: "View: Focus Active Editor Group",
    keys: [{ key: "ctrl+e", when: "sideBarFocus" }],
    action: { kind: "focusEditor" },
  },
  { id: "workbench.action.focusFirstEditorGroup", title: "View: Focus First Editor Group", keys: ["ctrl+1"], action: { kind: "focusGroup", index: 0 } },
  { id: "workbench.action.focusSecondEditorGroup", title: "View: Focus Second Editor Group", keys: ["ctrl+2"], action: { kind: "focusGroup", index: 1 } },
  { id: "workbench.view.explorer", title: "View: Show Explorer", keys: ["ctrl+shift+e"], action: { kind: "showView", view: "explorer" } },
  { id: "workbench.view.search", title: "View: Show Search", keys: ["ctrl+shift+f"], action: { kind: "showView", view: "search" } },
  { id: "workbench.view.scm", title: "View: Show Source Control", keys: ["ctrl+shift+g"], action: { kind: "showView", view: "scm" } },
  { id: "workbench.action.findInFiles", title: "Search: Find in Files", keys: ["ctrl+shift+f"], action: { kind: "showView", view: "search" } },
  { id: "workbench.action.openSettings", title: "Preferences: Open Settings", keys: ["ctrl+,"], action: { kind: "showView", view: "settings" } },
  { id: "workbench.action.openSettingsJson", title: "Preferences: Open User Settings (JSON)", action: { kind: "openSettingsFile", scope: "user" } },
  {
    id: "workbench.action.openWorkspaceSettingsFile",
    title: "Preferences: Open Workspace Settings (JSON)",
    action: { kind: "openSettingsFile", scope: "workspace" },
  },
  {
    id: "workbench.action.openGlobalKeybindings",
    title: "Preferences: Open Keyboard Shortcuts",
    keys: ["ctrl+k ctrl+s"],
    action: { kind: "openKeybindings" },
  },
  { id: "workbench.action.openGlobalKeybindingsFile", title: "Preferences: Open Keyboard Shortcuts (JSON)", action: { kind: "openKeybindingsFile" } },
  { id: "workbench.action.selectTheme", title: "Preferences: Color Theme", keys: ["ctrl+k ctrl+t"], action: { kind: "selectTheme" } },
  { id: "workbench.action.configureLocale", title: "Configure Display Language", action: { kind: "configureLocale" } },
  { id: "workbench.action.chat.open", title: "Agents: Open Chat", keys: ["ctrl+alt+i"], action: { kind: "showView", view: "agents" } },
  { id: "workbench.action.chat.newChat", title: "Agents: New Chat", keys: [{ key: "ctrl+n", when: "agentWorkspaceFocus" }], action: { kind: "agentsNew" } },
  { id: "vstui.chat", title: "Agents: Workspace", keys: [{ key: "ctrl+l", when: "activePanel != workbench.panel.repl || !panelFocus" }], action: { kind: "agentWorkspace", page: "chat" } },
  { id: "vstui.git", title: "Git: Changes", keys: ["ctrl+g"], action: { kind: "agentWorkspace", page: "git" } },
  {
    id: "vstui.chat.deleteLine", title: "Agents: Delete Current Line",
    keys: ["ctrl+d", "ctrl+shift+k"], when: "chatInputFocus", palette: "chatInputFocus",
    action: { kind: "agentWorkspace", page: "deleteChatLine" },
  },
  { id: "vstui.chat.plan", title: "Agents: Toggle Plan Mode", palette: "chatInputFocus", action: { kind: "agentWorkspace", page: "plan" } },
  { id: "vstui.chat.welcome", title: "Agents: Getting Started", palette: "chatInputFocus && !remoteName", action: { kind: "agentWorkspace", page: "welcome" } },
  { id: "vstui.provider", title: "Agents: Provider", keys: [{ key: "ctrl+u", when: "agentWorkspaceFocus" }], action: { kind: "agentWorkspace", page: "provider" } },
  { id: "vstui.chats", title: "Agents: Chats", keys: [{ key: "ctrl+r", when: "agentWorkspaceFocus" }], action: { kind: "agentWorkspace", page: "chats" } },
  { id: "workbench.action.chat.cancel", title: "Agents: Stop", action: { kind: "agentsStop" } },
  { id: "workbench.view.extensions", title: "View: Show Extensions", keys: ["ctrl+shift+x"], action: { kind: "showView", view: "extensions" } },
  { id: "workbench.extensions.action.installVSIX", title: "Extensions: Install from VSIX...", action: { kind: "extensionsInstallVsix" } },
  {
    id: "workbench.extensions.action.showInstalledExtensions",
    title: "Extensions: Show Installed Extensions",
    action: { kind: "extensionsShowInstalled" },
  },
  { id: "vstui.extensions.enable", title: "Extensions: Enable Extension", action: { kind: "extensionsPick", action: "enable" } },
  { id: "vstui.extensions.disable", title: "Extensions: Disable Extension", action: { kind: "extensionsPick", action: "disable" } },
  { id: "vstui.extensions.uninstall", title: "Extensions: Uninstall Extension", action: { kind: "extensionsPick", action: "uninstall" } },
  { id: "workbench.action.showOutputChannels", title: "Output: Show Output Channel...", action: { kind: "showOutput" } },
  { id: "opensshremotes.openEmptyWindowInCurrentWindow", title: "Remote-SSH: Connect to Host...", action: { kind: "remoteConnect" } },
  // In a remote window only; VS Code's Close Remote Connection has `remoteName` as its precondition.
  { id: "workbench.action.remote.reconnect", title: "Remote-SSH: Reconnect", palette: "remoteName", action: { kind: "remoteReconnect" } },
  { id: "workbench.action.remote.close", title: "Remote: Close Remote Connection", palette: "remoteName", action: { kind: "remoteClose" } },
  { id: "workbench.view.remote", title: "View: Show Remote Explorer", action: { kind: "showView", view: "remote" } },
  { id: "actions.find", title: "Find", keys: ["ctrl+f"], palette: TEXT_EDITOR, action: { kind: "find" } },
  { id: "editor.action.startFindReplaceAction", title: "Replace", keys: ["ctrl+h"], palette: TEXT_EDITOR, action: { kind: "replace" } },
  { id: "editor.action.nextMatchFindAction", title: "Find Next", keys: ["f3"], palette: TEXT_EDITOR, action: { kind: "findNext" } },
  { id: "editor.action.previousMatchFindAction", title: "Find Previous", keys: ["shift+f3"], palette: TEXT_EDITOR, action: { kind: "findPrevious" } },
  // Undo, Redo, Select All and the clipboard are VS Code's commands of the
  // palette with no condition: they act on the focused editor or field.
  { id: "undo", title: "Edit: Undo", keys: ["ctrl+z"], when: TEXT, action: editor("undo") },
  { id: "redo", title: "Edit: Redo", keys: ["ctrl+y", "ctrl+shift+z"], when: TEXT, action: editor("redo") },
  { id: "editor.action.selectAll", title: "Edit: Select All", keys: ["ctrl+a"], when: TEXT, action: editor("selectAll") },
  { id: "editor.action.clipboardCopyAction", title: "Edit: Copy", keys: ["ctrl+c"], when: TEXT, action: { kind: "copy", cut: false } },
  { id: "editor.action.clipboardCutAction", title: "Edit: Cut", keys: ["ctrl+x"], when: TEXT, action: { kind: "copy", cut: true } },
  { id: "editor.action.clipboardPasteAction", title: "Edit: Paste", keys: ["ctrl+v"], when: TEXT, action: { kind: "paste" } },
  {
    id: "editor.action.insertCursorAbove",
    title: "Edit: Add Cursor Above",
    keys: ["ctrl+alt+up", "shift+alt+up"],
    when: TEXT,
    palette: TEXT_EDITOR,
    action: editor("addCursorAbove"),
  },
  {
    id: "editor.action.insertCursorBelow",
    title: "Edit: Add Cursor Below",
    keys: ["ctrl+alt+down", "shift+alt+down"],
    when: TEXT,
    palette: TEXT_EDITOR,
    action: editor("addCursorBelow"),
  },
  ...cursor("cursorLeft", "left", ["left"]),
  ...cursor("cursorRight", "right", ["right"]),
  ...cursor("cursorUp", "up", ["up"]),
  ...cursor("cursorDown", "down", ["down"]),
  // Alt+Left as on macOS; terminals send Option+Left as ESC b, which is Alt+B.
  ...cursor("cursorWordLeft", "wordLeft", ["ctrl+left", "alt+left", "alt+b"]),
  ...cursor("cursorWordRight", "wordRight", ["ctrl+right", "alt+right", "alt+f"]),
  ...cursor("cursorHome", "lineStart", ["home"]),
  ...cursor("cursorEnd", "lineEnd", ["end"]),
  ...cursor("cursorTop", "docStart", ["ctrl+home"]),
  ...cursor("cursorBottom", "docEnd", ["ctrl+end"]),
  ...cursor("cursorPageUp", "pageUp", ["pageup"]),
  ...cursor("cursorPageDown", "pageDown", ["pagedown"]),
  { id: "deleteLeft", keys: ["backspace", "shift+backspace"], when: TEXT, action: editor("backspace") },
  { id: "deleteRight", keys: ["delete"], when: TEXT, action: editor("deleteForward") },
  // Option+Backspace arrives as Alt+Backspace (ESC DEL).
  { id: "deleteWordLeft", keys: ["ctrl+backspace", "alt+backspace"], when: TEXT, action: editor("deleteWordLeft") },
  { id: "deleteWordRight", keys: ["ctrl+delete", "alt+delete"], when: TEXT, action: editor("deleteWordRight") },
  // Ctrl+Enter needs the Kitty keyboard protocol; elsewhere it is Enter.
  {
    id: "editor.action.insertLineAfter",
    title: "Insert Line Below",
    keys: ["ctrl+enter"],
    when: TEXT,
    palette: WRITABLE_EDITOR,
    action: editor("insertLineAfter"),
  },
  {
    id: "editor.action.insertLineBefore",
    title: "Insert Line Above",
    keys: ["ctrl+shift+enter"],
    when: TEXT,
    palette: WRITABLE_EDITOR,
    action: editor("insertLineBefore"),
  },
  { id: "tab", keys: ["tab"], when: TEXT, action: editor("tab") },
  { id: "removeSecondaryCursors", keys: ["escape"], when: TEXT, action: editor("collapseCursors") },
  // After removeSecondaryCursors: Escape closes the find widget first.
  { id: "closeFindWidget", keys: ["escape"], when: "editorFocus && findWidgetVisible", action: { kind: "closeFind" } },
  { id: "type", action: { kind: "type" } },
  // Language features (stage 4). Their keys act on the editor's text.
  { id: "editor.action.revealDefinition", title: "Go to Definition", keys: ["f12"], when: TEXT, palette: TEXT_EDITOR, action: language("definition") },
  { id: "editor.action.goToTypeDefinition", title: "Go to Type Definition", palette: TEXT_EDITOR, action: language("typeDefinition") },
  { id: "editor.action.goToImplementation", title: "Go to Implementations", palette: TEXT_EDITOR, action: language("implementation") },
  { id: "editor.action.goToReferences", title: "Go to References", keys: ["shift+f12"], when: TEXT, palette: TEXT_EDITOR, action: language("references") },
  // Ctrl+Shift+O, Ctrl+Shift+- and Shift+Alt+F need the Kitty keyboard
  // protocol; without it Ctrl+- arrives as Ctrl+_.
  { id: "workbench.action.gotoSymbol", title: "Go to Symbol in Editor...", keys: ["ctrl+shift+o"], action: language("symbols") },
  { id: "workbench.action.navigateBack", title: "Go Back", keys: ["ctrl+-", "ctrl+_"], palette: "canNavigateBack", action: language("back") },
  { id: "workbench.action.navigateForward", title: "Go Forward", keys: ["ctrl+shift+-"], palette: "canNavigateForward", action: language("forward") },
  { id: "editor.action.rename", title: "Rename Symbol", keys: ["f2"], when: TEXT, palette: WRITABLE_EDITOR, action: language("rename") },
  { id: "editor.action.quickFix", title: "Quick Fix...", keys: ["ctrl+."], when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR, action: language("quickFix") },
  { id: "editor.action.refactor", title: "Refactor...", keys: ["ctrl+shift+r"], when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR + " && editorHasRefactor", action: language("refactor") },
  { id: "editor.action.sourceAction", title: "Source Action...", when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR + " && editorHasSourceAction", action: language("sourceAction") },
  { id: "editor.action.organizeImports", title: "Organize Imports", keys: ["shift+alt+o"], when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR + " && editorHasOrganizeImports", action: language("organizeImports") },
  { id: "editor.action.autoFix", title: "Auto Fix...", keys: ["shift+alt+."], when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR, action: language("autoFix") },
  { id: "editor.action.fixAll", title: "Fix All", when: "editorTextFocus && !editorReadonly", palette: ACTION_EDITOR, action: language("fixAll") },
  { id: "editor.action.triggerParameterHints", title: "Trigger Parameter Hints", keys: ["ctrl+shift+space"], when: TEXT, palette: TEXT_EDITOR, action: language("signature") },
  { id: "editor.action.wordHighlight.next", title: "Go to Next Symbol Highlight", keys: ["f7"], when: TEXT, palette: TEXT_EDITOR, action: language("highlightNext") },
  { id: "editor.action.wordHighlight.prev", title: "Go to Previous Symbol Highlight", keys: ["shift+f7"], when: TEXT, palette: TEXT_EDITOR, action: language("highlightPrev") },
  { id: "workbench.action.showAllSymbols", title: "Go to Symbol in Workspace...", keys: ["ctrl+t"], action: language("workspaceSymbols") },
  { id: "editor.action.smartSelect.expand", title: "Expand Selection", keys: ["shift+alt+right"], when: TEXT, palette: TEXT_EDITOR, action: language("expand") },
  { id: "editor.action.smartSelect.shrink", title: "Shrink Selection", keys: ["shift+alt+left"], when: TEXT, palette: TEXT_EDITOR, action: language("shrink") },
  { id: "editor.action.formatSelection", title: "Format Selection", keys: ["ctrl+k ctrl+f"], when: "editorTextFocus && !editorReadonly", palette: WRITABLE_EDITOR, action: language("formatSelection") },
  { id: "editor.action.formatDocument", title: "Format Document", keys: ["shift+alt+f"], when: TEXT, palette: WRITABLE_EDITOR, action: language("format") },
  { id: "editor.action.triggerSuggest", title: "Trigger Suggest", keys: ["ctrl+space"], when: TEXT, palette: WRITABLE_EDITOR, action: language("suggest") },
  // Without the Kitty keyboard protocol Ctrl+I arrives as Tab.
  {
    id: "editor.action.showHover",
    title: "Show or Focus Hover",
    keys: ["ctrl+k ctrl+i", "ctrl+k tab"],
    when: TEXT,
    palette: TEXT_EDITOR,
    action: language("hover"),
  },
  { id: "vstui.languageServer.restart", title: "Developer: Restart Language Server", action: language("restart") },
  // Folding (stage 12). Ctrl+Shift+[ and the Ctrl+K Ctrl+digit chords need
  // the Kitty keyboard protocol: elsewhere Ctrl+[ arrives as Escape, Ctrl+J
  // as Enter and Ctrl+/ as Ctrl+_.
  folding("editor.fold", "Fold", { type: "fold" }, ["ctrl+shift+["]),
  folding("editor.unfold", "Unfold", { type: "unfold" }, ["ctrl+shift+]"]),
  folding("editor.toggleFold", "Toggle Fold", { type: "toggleFold" }, ["ctrl+k ctrl+l"]),
  folding("editor.foldRecursively", "Fold Recursively", { type: "foldRecursively" }, ["ctrl+k ctrl+["]),
  folding("editor.unfoldRecursively", "Unfold Recursively", { type: "unfoldRecursively" }, ["ctrl+k ctrl+]"]),
  folding("editor.foldAll", "Fold All", { type: "foldAll" }, ["ctrl+k ctrl+0"]),
  folding("editor.unfoldAll", "Unfold All", { type: "unfoldAll" }, ["ctrl+k ctrl+j", "ctrl+k enter"]),
  ...[1, 2, 3, 4, 5, 6, 7].map((level) => folding(`editor.foldLevel${level}`, `Fold Level ${level}`, { type: "foldLevel", level }, [`ctrl+k ctrl+${level}`])),
  folding("editor.foldAllBlockComments", "Fold All Block Comments", { type: "foldAllBlockComments" }, ["ctrl+k ctrl+/", "ctrl+k ctrl+_"]),
  folding("editor.foldAllMarkerRegions", "Fold All Regions", { type: "foldAllMarkerRegions" }, ["ctrl+k ctrl+8"]),
  folding("editor.unfoldAllMarkerRegions", "Unfold All Regions", { type: "unfoldAllMarkerRegions" }, ["ctrl+k ctrl+9"]),
  // The Outline view (stage 12). Its actions are in its title bar, not in
  // the palette (VS Code's `f1: false`); keybindings.json can bind them.
  { id: "outline.focus", title: "Explorer: Focus on Outline View", action: outline("focus") },
  { id: "outline.collapse", title: "Collapse All", palette: "false", action: outline("collapse") },
  { id: "outline.followCursor", title: "Follow Cursor", palette: "false", action: outline("followCursor") },
  { id: "outline.filterOnType", title: "Filter on Type", palette: "false", action: outline("filterOnType") },
  { id: "outline.sortByPosition", title: "Sort By: Position", palette: "false", action: outline("sortByPosition") },
  { id: "outline.sortByName", title: "Sort By: Name", palette: "false", action: outline("sortByName") },
  { id: "outline.sortByKind", title: "Sort By: Category", palette: "false", action: outline("sortByKind") },
  // Breadcrumbs (stage 12). Ctrl+Shift+. and Ctrl+Shift+; need the Kitty
  // keyboard protocol. The keys of the focused bar are VS Code's.
  { id: "breadcrumbs.toggle", title: "View: Toggle Breadcrumbs", action: breadcrumbs("toggle") },
  {
    id: "breadcrumbs.focusAndSelect",
    title: "Focus and Select Breadcrumbs",
    keys: ["ctrl+shift+."],
    when: BREADCRUMBS,
    palette: BREADCRUMBS,
    action: breadcrumbs("focusAndSelect"),
  },
  { id: "breadcrumbs.focus", title: "Focus Breadcrumbs", keys: ["ctrl+shift+;"], when: BREADCRUMBS, palette: BREADCRUMBS, action: breadcrumbs("focus") },
  { id: "breadcrumbs.focusNext", keys: ["right"], when: "breadcrumbsActive", action: breadcrumbs("focusNext") },
  { id: "breadcrumbs.focusPrevious", keys: ["left"], when: "breadcrumbsActive", action: breadcrumbs("focusPrevious") },
  { id: "breadcrumbs.selectFocused", keys: ["enter", "down"], when: "breadcrumbsActive", action: breadcrumbs("selectFocused") },
  { id: "breadcrumbs.revealFocused", keys: ["space", "ctrl+enter"], when: "breadcrumbsActive", action: breadcrumbs("revealFocused") },
  { id: "breadcrumbs.selectEditor", keys: ["escape"], when: "breadcrumbsActive", action: breadcrumbs("selectEditor") },
  { id: "workbench.trust.manage", title: "Workspaces: Manage Workspace Trust", action: { kind: "manageTrust" } },
  // The panel and the terminal (stage 5). Ctrl+` needs the Kitty keyboard
  // protocol: elsewhere it arrives as Ctrl+Space.
  { id: "workbench.action.togglePanel", title: "View: Toggle Panel", keys: ["ctrl+j"], action: { kind: "togglePanel" } },
  { id: "workbench.actions.view.problems", title: "View: Toggle Problems", keys: ["ctrl+shift+m"], action: { kind: "toggleProblems" } },
  { id: "workbench.action.terminal.toggleTerminal", title: "View: Toggle Terminal", keys: ["ctrl+`"], action: { kind: "toggleTerminal" } },
  { id: "workbench.action.terminal.new", title: "Terminal: Create New Terminal", keys: ["ctrl+shift+`", "ctrl+shift+~"], action: { kind: "newTerminal" } },
  // The commands on a terminal: VS Code's precondition, `terminalAvailable`,
  // holds wherever a shell can start; vstui lists them with a terminal open.
  { id: "workbench.action.terminal.kill", title: "Terminal: Kill the Active Terminal Instance", palette: "terminalIsOpen", action: terminal("kill") },
  { id: "workbench.action.terminal.focusNext", title: "Terminal: Focus Next Terminal", palette: "terminalIsOpen", action: terminal("next") },
  { id: "workbench.action.terminal.focusPrevious", title: "Terminal: Focus Previous Terminal", palette: "terminalIsOpen", action: terminal("previous") },
  { id: "workbench.action.terminal.clear", title: "Terminal: Clear", palette: "terminalIsOpen", action: terminal("clear") },
  { id: "workbench.action.terminal.rename", title: "Terminal: Rename", palette: "terminalIsOpen", action: terminal("rename") },
  // For keybindings.json with its text: not in VS Code's palette (`f1: false`).
  {
    id: "workbench.action.terminal.sendSequence",
    title: "Terminal: Send Custom Sequence to Terminal",
    palette: "false",
    action: { kind: "terminalSend" },
  },
  // Tasks (stage 8). Ctrl+Shift+B needs the Kitty keyboard protocol;
  // elsewhere it arrives as Ctrl+B.
  { id: "workbench.action.tasks.runTask", title: "Tasks: Run Task", action: tasks("runTask") },
  { id: "workbench.action.tasks.build", title: "Tasks: Run Build Task", keys: ["ctrl+shift+b"], when: "taskCommandsRegistered", action: tasks("build") },
  { id: "workbench.action.tasks.test", title: "Tasks: Run Test Task", action: tasks("test") },
  // With a task running, as VS Code's palette entry of task.contribution
  // (TASK_RUNNING_STATE). Restart Running Task and Show Running Tasks are
  // always listed there: with none they say there is no running task.
  { id: "workbench.action.tasks.terminate", title: "Tasks: Terminate Task", palette: "taskRunning", action: tasks("terminate") },
  { id: "workbench.action.tasks.restartTask", title: "Tasks: Restart Running Task", action: tasks("restart") },
  { id: "workbench.action.tasks.reRunTask", title: "Tasks: Rerun Last Task", action: tasks("rerun") },
  { id: "workbench.action.tasks.showTasks", title: "Tasks: Show Running Tasks", action: tasks("showRunning") },
  { id: "workbench.action.tasks.configureTaskRunner", title: "Tasks: Configure Task", action: tasks("configure") },
  { id: "workbench.action.tasks.configureDefaultBuildTask", title: "Tasks: Configure Default Build Task", action: tasks("configureDefaultBuild") },
  { id: "workbench.action.tasks.configureDefaultTestTask", title: "Tasks: Configure Default Test Task", action: tasks("configureDefaultTest") },
  // Snippets (stage 8). Snippet mode's keys come after `tab` and Escape's
  // other commands: they win where their `when` holds.
  { id: "editor.action.insertSnippet", title: "Snippets: Insert Snippet", palette: WRITABLE_EDITOR, action: snippets("insert") },
  // VS Code's earlier name is still found.
  {
    id: "workbench.action.openSnippets",
    title: "Snippets: Configure Snippets",
    aliases: ["Preferences: Configure User Snippets"],
    action: snippets("configure"),
  },
  { id: "jumpToNextSnippetPlaceholder", keys: ["tab"], when: `${SNIPPET_MODE} && hasNextTabstop`, action: snippets("next") },
  { id: "jumpToPrevSnippetPlaceholder", keys: ["shift+tab"], when: `${SNIPPET_MODE} && hasPrevTabstop`, action: snippets("prev") },
  { id: "leaveSnippet", keys: ["escape", "shift+escape"], when: SNIPPET_MODE, action: snippets("leave") },
  // editor.tabCompletion: Tab after a snippet's prefix inserts it; where
  // the `when` does not hold, `tab` indents and nothing is asked.
  {
    id: "insertBestCompletion",
    keys: ["tab"],
    when: "config.editor.tabCompletion != 'off' && editorTextFocus && !editorReadonly && !inSnippetMode && !suggestWidgetVisible && atEndOfWord",
    action: snippets("tabComplete"),
  },
  // The picker's commands, for keybindings.json: VS Code has no default
  // keys for them on Linux.
  { id: "workbench.action.quickOpenSelectNext", when: "inQuickOpen", action: { kind: "pickerKey", key: "down" } },
  { id: "workbench.action.quickOpenSelectPrevious", when: "inQuickOpen", action: { kind: "pickerKey", key: "up" } },
  { id: "workbench.action.acceptSelectedQuickOpenItem", when: "inQuickOpen", action: { kind: "pickerKey", key: "return" } },
  { id: "workbench.action.closeQuickOpen", when: "inQuickOpen", action: { kind: "pickerKey", key: "escape" } },
  { id: "workbench.files.action.compareFileWith", title: "File: Compare Active File With...", palette: "compareFileAvailable", action: diff("compare") },
  { id: "workbench.files.action.compareWithSaved", title: "File: Compare Active File with Saved", keys: ["ctrl+k d"], when: TEXT, palette: "compareFileAvailable", action: diff("saved") },
  { id: "selectForCompare", title: "File: Select for Compare", palette: "compareFileAvailable || filesExplorerFocus", action: diff("select") },
  { id: "compareSelected", title: "File: Compare with Selected", palette: "resourceSelectedForCompare && (compareFileAvailable || filesExplorerFocus)", action: diff("selected") },
  { id: "git.openChange", title: "Git: Open Changes", palette: "compareFileAvailable || focusedView == workbench.scm", action: diff("git") },
  { id: "git.openFile", title: "Git: Open File", keys: ["enter"], when: "diffEditorFocus", palette: "isInDiffEditor || focusedView == workbench.scm", action: diff("open") },
  { id: "workbench.action.compareEditor.nextChange", title: "Go to Next Change", keys: ["n"], when: "diffEditorFocus", palette: "isInDiffEditor", action: diff("next") },
  { id: "workbench.action.compareEditor.previousChange", title: "Go to Previous Change", keys: ["p"], when: "diffEditorFocus", palette: "isInDiffEditor", action: diff("previous") },
  { id: "toggle.diff.renderSideBySide", title: "Diff Editor: Toggle Inline View", keys: ["tab"], when: "diffEditorFocus", palette: "isInDiffEditor", action: diff("layout") },
  { id: "toggle.diff.ignoreTrimWhitespace", title: "Diff Editor: Toggle Ignore Trim Whitespace", palette: "isInDiffEditor", action: diff("whitespace") },
  { id: "workbench.action.compareEditor.swapSides", title: "Diff Editor: Swap Sides", palette: "canSwapDiffSides", action: diff("swap") },
  { id: "vstui.diff.refresh", title: "Diff Editor: Refresh", palette: "isInDiffEditor", action: diff("refresh") },
  // The Markdown preview (stage 9). Ctrl+Shift+V needs the Kitty keyboard
  // protocol: elsewhere it arrives as Ctrl+V. Ctrl+K V again, also from the
  // preview, closes the side preview. In the palette as the
  // `menus.commandPalette` of VS Code's markdown-language-features (without
  // its notebook and custom editor parts).
  {
    id: "markdown.showPreview",
    title: "Markdown: Open Preview",
    keys: [{ key: "ctrl+shift+v", when: MARKDOWN_EDITOR }],
    palette: MARKDOWN_EDITOR,
    action: markdown("showPreview"),
  },
  {
    id: "markdown.showPreviewToSide",
    title: "Markdown: Open Preview to the Side",
    keys: [{ key: "ctrl+k v", when: `${MARKDOWN_EDITOR} || markdownPreviewFocus` }],
    palette: MARKDOWN_EDITOR,
    action: markdown("showPreviewToSide"),
  },
  {
    id: "markdown.showLockedPreviewToSide",
    title: "Markdown: Open Locked Preview to the Side",
    palette: MARKDOWN_EDITOR,
    action: markdown("showLockedPreviewToSide"),
  },
  {
    id: "markdown.showSource",
    title: "Markdown: Show Source",
    keys: [{ key: "ctrl+shift+v", when: "markdownPreviewFocus" }],
    palette: MARKDOWN_PREVIEW,
    action: markdown("showSource"),
  },
  { id: "markdown.preview.toggleLock", title: "Markdown: Toggle Preview Locking", palette: MARKDOWN_PREVIEW, action: markdown("toggleLock") },
  { id: "markdown.preview.refresh", title: "Markdown: Refresh Preview", palette: `${MARKDOWN_EDITOR} || ${MARKDOWN_PREVIEW}`, action: markdown("refresh") },
  { id: "workbench.action.quit", title: "Quit", keys: ["ctrl+q"], action: { kind: "quit" } },
  // Run and Debug (stage 7). Last: in a debug session Ctrl+K Ctrl+I shows
  // the debug hover, as the later binding wins.
  ...DEBUG_COMMANDS,
]

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c]))

export function commandSpec(id: string): CommandSpec | undefined {
  return BY_ID.get(id)
}

/** The parts of a registry title that are translated apart, as VS Code
 * translates a command's category ("View") and its name: "View: Toggle
 * Sidebar" has two. */
export function titleParts(title: string): string[] {
  const colon = title.indexOf(": ")
  return colon < 0 ? [title] : [title.slice(0, colon), title.slice(colon + 2)]
}

/** A registry title in the display language. */
export function localTitle(title: string): string {
  return titleParts(title).map(translate).join(": ")
}

/** The registry's palette clauses, parsed. A clause that does not parse
 * (a test catches it) lists its command. */
const PALETTE_WHEN = new Map(
  COMMANDS.flatMap((c) => {
    const parsed = c.palette ? parseWhen(c.palette) : null
    return parsed && "when" in parsed ? [[c.id, parsed.when] as const] : []
  }),
)

type Entry = { itemId: string; command: Command }

/** Built-in commands with a title, then `extra` (the extensions'); with a
 * context, only those the palette lists there. */
function listed(extra: Command[], context?: (key: string) => unknown): Entry[] {
  const builtin = COMMANDS.flatMap((c) =>
    c.title
      ? [{ itemId: c.id, command: { id: c.id, title: localTitle(c.title), english: c.title, aliases: c.aliases, when: PALETTE_WHEN.get(c.id), action: c.action } }]
      : [],
  )
  const all = [...builtin, ...extra.map((command) => ({ itemId: `ext:${command.id}`, command }))]
  return context ? all.filter(({ command }) => !command.when || evaluate(command.when, context)) : all
}

/** Commands that match the query, best first, with the key `keyLabel` gives
 * each. A translated command is found by its English title too, which
 * shows as its detail (VS Code's command alias). With `palette`, only the
 * commands its context lists; without a query, its recently used commands
 * come first, most recent first, then the others, each part labelled on
 * its first item as VS Code's separators. */
export function commandItems(query: string, extra: Command[], keyLabel: (id: string) => string | undefined, palette?: PaletteState): PickerItem[] {
  const entries = listed(extra, palette?.context)
  const item = ({ itemId, command }: Entry, group?: string): PickerItem => {
    const detail = command.english && command.english !== command.title ? command.english : undefined
    return { id: itemId, label: command.title, labelMatches: [], detail, detailMatches: [], keys: keyLabel(command.id), group }
  }
  if (!query.trim()) {
    // As VS Code: by title, as the display language sorts them.
    const compare = new Intl.Collator(currentLocale()).compare
    const sorted = [...entries].sort((a, b) => compare(a.command.title, b.command.title))
    // A built-in command comes before an extension's of the same id.
    const byId = new Map<string, Entry>()
    for (const entry of entries) if (!byId.has(entry.command.id)) byId.set(entry.command.id, entry)
    const recent = (palette?.recent ?? []).flatMap((id) => byId.get(id) ?? [])
    if (recent.length === 0) return sorted.map((e) => item(e))
    const used = new Set(recent)
    return [
      ...recent.map((e, i) => item(e, i === 0 ? t("recently used") : undefined)),
      ...sorted.filter((e) => !used.has(e)).map((e, i) => item(e, i === 0 ? t("other commands") : undefined)),
    ]
  }
  return entries
    .flatMap((entry, order) => {
      const { title, english, aliases } = entry.command
      const detail = english && english !== title ? english : undefined
      const match = fuzzyMatch(query, title)
      if (match) return [{ ...entry, order, detail, match, detailMatches: [] as number[] }]
      const byEnglish = detail ? fuzzyMatch(query, detail) : null
      if (byEnglish) return [{ ...entry, order, detail, match: { score: byEnglish.score, indices: [] as number[] }, detailMatches: byEnglish.indices }]
      // Found by another name: nothing of the title to mark.
      const scores = (aliases ?? []).flatMap((alias) => fuzzyMatch(query, alias)?.score ?? [])
      return scores.length ? [{ ...entry, order, detail, match: { score: Math.max(...scores), indices: [] as number[] }, detailMatches: [] as number[] }] : []
    })
    .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
    .map(({ itemId, command, match, detail, detailMatches }) => ({
      id: itemId,
      label: command.title,
      labelMatches: match.indices,
      detail,
      detailMatches,
      keys: keyLabel(command.id),
    }))
}

/** The command of a picker item id. */
export function commandById(itemId: string, extra: Command[]): Command | undefined {
  return listed(extra).find((e) => e.itemId === itemId)?.command
}
