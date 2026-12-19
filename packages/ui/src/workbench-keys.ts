// The workbench's side of key bindings: the context keys `when` clauses
// test, the rows of Preferences: Open Keyboard Shortcuts, and the entries a
// recorded key writes to keybindings.json.

import type { BufferState, DebugState, KeybindingEntry, KeybindingsState } from "@vstui/protocol"
import { COMMANDS, localTitle } from "./commands"
import { DEBUG_TERMINAL_COMMANDS, debugContextKeys } from "./debug-commands"
import type { Binding, Source } from "./keybindings"
import { keysLabel, keysString, type Chord } from "./keys"
import { t } from "./l10n"
import { evaluate } from "./when"
import type { SidebarView } from "./panels"
import type { PickerItem } from "./picker"

export type ContextSource = {
  focus: "editor" | "sidebar" | "find" | "panel" | "breadcrumbs" | "chat" | "git"
  pickerOpen: boolean
  chatInputFocus?: boolean
  sidebarOpen: boolean
  sidebarView: SidebarView
  /** The focused sidebar view's focus is in a text field, such as a query. */
  sidebarTextInput: boolean
  findOpen: boolean
  panelOpen: boolean
  /** The panel's shown tab: "problems" or "terminal". */
  panelView: string | null
  terminalCount: number
  /** The completion list, the rename box and the hover. */
  actionKinds?: string[]
  suggestOpen: boolean
  renameOpen: boolean
  hoverOpen: boolean
  /** Workspace Trust: whether the folder is trusted. */
  trusted: boolean
  /** A task runs (`taskRunning`). */
  taskRunning?: boolean
  tab: BufferState | null
  /** The active editor is a Markdown preview (then `tab` is null). */
  preview?: { locked: boolean } | null
  diff?: { source: { kind: string } } | null
  selectedForCompare?: boolean
  /** Any editor is open, in any group (`editorIsOpen`). */
  editorOpen?: boolean
  /** Go Back and Go Forward have somewhere to go. */
  navigate?: { back: boolean; forward: boolean }
  /** The window shows a folder on a remote host (`remoteName`). */
  remote?: boolean
  /** The effective settings, for `config.*` keys. */
  settings: Record<string, unknown>
  /** Keys that extensions set with the `setContext` command. */
  extra: Map<string, unknown>
  platform: string
  /** The debug session, for `inDebugMode`, `debugState` and the like. */
  debug?: DebugState
  /** The breadcrumbs bar shows (`breadcrumbsVisible`). */
  breadcrumbsVisible?: boolean
  /** The Outline view has the focus in the Explorer, and its state. */
  outline?: { focus: boolean; followCursor: boolean; filterOnType: boolean; sortBy: string; allCollapsed: boolean; filtered: boolean }
}

const NO_DEBUG: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }

const VIEWLETS: Record<SidebarView, { viewlet: string; view?: string }> = {
  explorer: { viewlet: "workbench.view.explorer", view: "workbench.explorer.fileView" },
  search: { viewlet: "workbench.view.search", view: "workbench.view.search" },
  scm: { viewlet: "workbench.view.scm", view: "workbench.scm" },
  agents: { viewlet: "workbench.view.agents" },
  remote: { viewlet: "workbench.view.remote" },
  extensions: { viewlet: "workbench.view.extensions", view: "workbench.views.extensions.installed" },
  settings: { viewlet: "workbench.view.settings" },
  debug: { viewlet: "workbench.view.debug", view: "workbench.debug.variablesView" },
}

/** VS Code's ids of the panel's tabs, for `activePanel`. */
const PANELS: Record<string, string> = { problems: "workbench.panel.markers", terminal: "terminal", debugConsole: "workbench.panel.repl" }

function supportsAction(kinds: string[] | undefined, kind: string): boolean {
  return !!kinds && (kinds.length === 0 || kinds.some(k => k === kind || k.startsWith(kind + ".") || kind.startsWith(k + ".")))
}

/** The context keys of the workbench as VS Code names them. A key that
 * vstui knows wins over one that an extension set. */
export function contextKeys(s: ContextSource): (key: string) => unknown {
  // The welcome page is no editor.
  const editorFocus = !s.pickerOpen && s.tab !== null && (s.focus === "editor" || s.focus === "find")
  const editorTextFocus = editorFocus && s.focus === "editor"
  const sideBarFocus = !s.pickerOpen && s.sidebarOpen && (s.focus === "sidebar" || s.focus === "git")
  const agentWorkspaceFocus = !s.pickerOpen && (s.focus === "chat" || s.focus === "git")
  const panelFocus = !s.pickerOpen && s.panelOpen && s.focus === "panel"
  // Text fields outside the editor: the find widget's and the sidebar's.
  const fieldFocus = !s.pickerOpen && (s.focus === "chat" || (s.focus === "find" && s.findOpen) || (sideBarFocus && s.sidebarTextInput))
  const viewlet = s.sidebarOpen ? VIEWLETS[s.sidebarView] : undefined
  const path = s.tab?.path ?? ""
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.lastIndexOf(".")
  const selections = s.tab?.frame.lines.some((l) => l.selections.length > 0) ?? false
  const keys: Record<string, unknown> = {
    agentWorkspaceFocus,
    chatInputFocus: !s.pickerOpen && s.focus === "chat" && !!s.chatInputFocus,
    editorFocus,
    editorTextFocus,
    textInputFocus: editorTextFocus || fieldFocus,
    inputFocus: s.pickerOpen || fieldFocus,
    editorHasSelection: Boolean(s.tab) && selections,
    editorHasMultipleSelections: (s.tab?.cursorCount ?? 0) > 1,
    editorHasCodeActionsProvider: !!s.actionKinds,
    editorHasRefactor: supportsAction(s.actionKinds, "refactor"),
    editorHasSourceAction: supportsAction(s.actionKinds, "source"),
    editorHasOrganizeImports: supportsAction(s.actionKinds, "source.organizeImports"),
    editorReadonly: !!s.diff || !!s.tab?.readOnly,
    isInDiffEditor: !!s.diff,
    diffEditorFocus: !s.pickerOpen && s.focus === "editor" && !!s.diff,
    canSwapDiffSides: s.diff?.source.kind === "files",
    compareFileAvailable: !!s.tab && !s.tab.isVirtual,
    resourceSelectedForCompare: !!s.selectedForCompare,
    // The server's language id (VS Code's, with files.associations).
    editorLangId: s.tab ? (s.tab.language ?? "plaintext") : undefined,
    // The active editor, by VS Code's editor ids.
    editorIsOpen: s.editorOpen ?? false,
    activeEditor: s.tab ? (s.tab.isVirtual ? "workbench.editors.textResourceEditor" : "workbench.editors.files.textFileEditor") : s.diff ? "workbench.editors.textDiffEditor" : s.preview ? "WebviewEditor" : undefined,
    resourceLangId: s.tab ? (s.tab.language ?? "plaintext") : undefined,
    resourceFilename: s.tab ? name : undefined,
    resourceExtname: s.tab ? (dot > 0 ? name.slice(dot) : "") : undefined,
    sideBarVisible: s.sidebarOpen,
    sideBarFocus,
    explorerViewletVisible: s.sidebarOpen && s.sidebarView === "explorer",
    filesExplorerFocus: sideBarFocus && s.sidebarView === "explorer" && !s.outline?.focus,
    searchViewletVisible: s.sidebarOpen && s.sidebarView === "search",
    activeViewlet: viewlet?.viewlet,
    view: sideBarFocus ? (s.sidebarView === "explorer" && s.outline?.focus ? "outline" : viewlet?.view) : undefined,
    focusedView: sideBarFocus ? (s.sidebarView === "explorer" && s.outline?.focus ? "outline" : viewlet?.view) : undefined,
    panelVisible: s.panelOpen,
    panelFocus,
    activePanel: s.panelOpen && s.panelView ? (PANELS[s.panelView] ?? s.panelView) : undefined,
    problemFocus: panelFocus && s.panelView === "problems",
    terminalFocus: panelFocus && s.panelView === "terminal" && s.terminalCount > 0,
    terminalIsOpen: s.terminalCount > 0,
    suggestWidgetVisible: s.suggestOpen,
    renameInputVisible: s.renameOpen,
    editorHoverVisible: s.hoverOpen,
    isWorkspaceTrusted: s.trusted,
    // A window shows one folder; a remote one is VS Code's Remote-SSH's.
    workspaceFolderCount: 1,
    remoteName: s.remote ? "ssh-remote" : "",
    canNavigateBack: s.navigate?.back ?? false,
    canNavigateForward: s.navigate?.forward ?? false,
    // Snippet mode of the active editor.
    inSnippetMode: editorFocus && Boolean(s.tab?.snippet),
    hasNextTabstop: editorFocus && Boolean(s.tab?.snippet?.hasNext),
    hasPrevTabstop: editorFocus && Boolean(s.tab?.snippet?.hasPrev),
    atEndOfWord: editorTextFocus && atEndOfWord(s.tab),
    taskRunning: s.taskRunning ?? false,
    // vstui's task commands are there from the start.
    taskCommandsRegistered: true,
    findWidgetVisible: s.findOpen,
    // `editor.folding` of the active editor.
    foldingEnabled: s.tab !== null && s.settings["editor.folding"] !== false,
    // Breadcrumbs: a file's editor can have them; they show; they have the focus.
    breadcrumbsPossible: s.tab !== null && !s.tab.isVirtual,
    breadcrumbsVisible: s.breadcrumbsVisible ?? false,
    breadcrumbsActive: !s.pickerOpen && s.focus === "breadcrumbs",
    // The Outline view, as VS Code's outline pane sets them.
    outlineFollowsCursor: s.outline?.followCursor ?? true,
    outlineFiltersOnType: s.outline?.filterOnType ?? true,
    outlineSortMode: s.outline?.sortBy ?? "position",
    outlineAllCollapsed: s.outline?.allCollapsed ?? false,
    outlineFiltered: s.outline?.filtered ?? false,
    // The Markdown preview, as VS Code's Markdown extension and webviews set them.
    markdownPreviewFocus: !s.pickerOpen && s.focus === "editor" && Boolean(s.preview),
    activeWebviewPanelId: s.preview ? "markdown.preview" : undefined,
    inQuickOpen: s.pickerOpen,
    isLinux: s.platform === "linux",
    isMac: s.platform === "darwin",
    isWindows: s.platform === "win32",
    ...debugContextKeys(s.debug ?? NO_DEBUG, panelFocus && s.panelView === "debugConsole"),
  }
  return (key) => {
    if (key in keys) return keys[key]
    if (key.startsWith("config.")) return s.settings[key.slice("config.".length)]
    return s.extra.get(key)
  }
}

const WORD_CHAR = /[\p{L}\p{N}_]/u

/** The primary cursor is right after a word char and not before one, by
 * the cells drawn: Tab there may complete a snippet's prefix. */
function atEndOfWord(tab: BufferState | null): boolean {
  const cursor = tab?.frame.cursors?.find((c) => c.primary)
  const text = cursor ? tab?.frame.lines[cursor.row]?.text : undefined
  if (!cursor || text === undefined || cursor.col === 0) return false
  return WORD_CHAR.test(text[cursor.col - 1] ?? "") && !WORD_CHAR.test(text[cursor.col] ?? "")
}

/** Commands that run while the picker is open: the rest of the keys go to it. */
const PICKER_COMMANDS = new Set([
  "workbench.action.quickOpen",
  "workbench.action.showCommands",
  "workbench.action.quit",
  "workbench.action.quickOpenSelectNext",
  "workbench.action.quickOpenSelectPrevious",
  "workbench.action.acceptSelectedQuickOpenItem",
  "workbench.action.closeQuickOpen",
])

/** Commands whose keys a focused terminal keeps (VS Code's commands to skip
 * the shell, kept small): every other key goes to the shell. */
const TERMINAL_COMMANDS = new Set([
  "workbench.action.terminal.toggleTerminal",
  "workbench.action.terminal.new",
  "workbench.action.showCommands",
  "workbench.action.togglePanel",
  "workbench.actions.view.problems",
  "workbench.action.terminal.sendSequence",
  "workbench.action.quit",
  ...DEBUG_TERMINAL_COMMANDS,
])

/** Which bindings apply now, by the context keys `get`. With the picker
 * open, or in a focused terminal, only the keys of `PICKER_COMMANDS` or
 * `TERMINAL_COMMANDS` and the user's keys with a `when` clause (that holds
 * there) apply: the other keys are the picker's or the shell's. */
export function bindingFilter(get: (key: string) => unknown, pickerOpen: boolean, terminal = false): (b: Binding) => boolean {
  return (b) => {
    const userWhen = b.source === "user" && b.when !== null
    if (pickerOpen && !PICKER_COMMANDS.has(b.command) && !userWhen) return false
    if (terminal && !TERMINAL_COMMANDS.has(b.command) && !userWhen) return false
    // Extensions' keys work in the editor only: the find widget and the
    // sidebar views have text fields and keys of their own.
    if (b.source === "extension" && get("editorTextFocus") !== true) return false
    return !b.when || evaluate(b.when, get)
  }
}

/** The errors of keybindings.json and of its bindings, for the status
 * bar: without the file's long path. */
export function keybindingErrors(state: KeybindingsState, compileErrors: string[]): string[] {
  const path = state.path
  const own = state.errors.map((e) => (path && e.startsWith(`${path}: `) ? e.slice(path.length + 2) : e))
  return [...own, ...compileErrors].map((e) => t("Keybindings: {0}", e))
}

/** Where a binding comes from, as the shortcuts list shows it. */
function sourceLabel(source: Source): string {
  switch (source) {
    case "default":
      return t("Default")
    case "extension":
      return t("Extension")
    case "user":
      return t("User")
  }
}

/** What a row of the shortcuts list stands for, as its item id. */
type Row = { command: string; key: string; when: string; args: unknown }

/** The rows of Preferences: Open Keyboard Shortcuts: each binding, the one
 * that wins first, and each command without a key. A built-in command's
 * title is in the display language; its English title, when that differs,
 * starts the detail, so a search finds it by either. */
export function shortcutItems(bindings: Binding[], extensionCommands: { id: string; title: string }[]): PickerItem[] {
  const titles = new Map<string, { title: string; english?: string }>()
  for (const c of COMMANDS) if (c.title) titles.set(c.id, { title: localTitle(c.title), english: c.title })
  for (const c of extensionCommands) titles.set(c.id, { title: c.title })
  const ids = [...new Set([...COMMANDS.map((c) => c.id), ...extensionCommands.map((c) => c.id), ...bindings.map((b) => b.command)])]
  return ids.flatMap((command) => {
    const named = titles.get(command)
    const label = named?.title ?? command
    const english = named?.english && named.english !== label ? named.english : ""
    const own = bindings.filter((b) => b.command === command).reverse()
    if (own.length === 0) {
      const detail = [english, command].filter(Boolean).join("  ")
      return [{ id: JSON.stringify({ command, key: "", when: "", args: null } satisfies Row), label, labelMatches: [], detail }]
    }
    return own.map((b) => {
      const row: Row = { command, key: keysString(b.keys), when: b.whenText, args: b.args ?? null }
      const detail = [english, command, b.whenText ? `when: ${b.whenText}` : "", sourceLabel(b.source)].filter(Boolean).join("  ")
      return { id: JSON.stringify(row), label, labelMatches: [], detail, keys: keysLabel(b.keys) }
    })
  })
}

/** What keybindings.json gets when the row `itemId` takes `keys`: as VS
 * Code does, the row's old key is removed and the new one added. */
export function recordedEntries(itemId: string, keys: Chord[]): KeybindingEntry[] {
  const row = JSON.parse(itemId) as Row
  const when = row.when || null
  const add: KeybindingEntry = { key: keysString(keys), command: row.command, when, args: row.args ?? null }
  if (!row.key) return [add]
  return [{ key: row.key, command: `-${row.command}`, when, args: null }, add]
}

/** The keys pressed while recording: one key or a chord of two. */
export class KeyRecorder {
  keys: Chord[] = []

  press(chord: Chord): void {
    this.keys = this.keys.length >= 2 ? [chord] : [...this.keys, chord]
  }

  label(): string {
    return keysLabel(this.keys)
  }
}
