// The actions keys and commands run, and the keys that are no bindings:
// typing in the editor and moving in the explorer.

import type { EditorCommand, SettingsScope } from "@vstui/protocol"
import type { DiffCommand } from "./diff-editor"
import type { DebugIntent } from "./debug-commands"
import type { SidebarView } from "./panels"
import type { SnippetCommand } from "./snippets-ui"
import type { TaskCommand } from "./tasks-ui"

/** The fields of OpenTUI's KeyEvent that the bindings read. */
export type KeyInput = {
  name: string
  sequence: string
  ctrl: boolean
  shift: boolean
  meta: boolean
  option: boolean
  /** Cmd (Kitty protocol): counts as Ctrl, as `cmd+` in key strings. */
  super?: boolean
}

/** Language features, from a language server or another source. */
export type LanguageCommand =
  | "definition"
  | "typeDefinition"
  | "implementation"
  | "references"
  | "rename"
  | "format"
  | "suggest"
  | "hover"
  | "quickFix"
  | "refactor"
  | "sourceAction"
  | "organizeImports"
  | "autoFix"
  | "fixAll"
  | "signature"
  | "highlightNext"
  | "highlightPrev"
  | "workspaceSymbols"
  | "expand"
  | "shrink"
  | "formatSelection"
  | "symbols"
  | "restart"
  | "back"
  | "forward"

/** Commands on the active terminal. */
export type TerminalCommand = "kill" | "next" | "previous" | "clear" | "rename"

/** The Outline view's commands (VS Code's `outline.*`). */
export type OutlineCommand = "focus" | "collapse" | "followCursor" | "filterOnType" | "sortByPosition" | "sortByName" | "sortByKind"

/** The breadcrumbs' commands (VS Code's `breadcrumbs.*`). */
export type BreadcrumbsCommand =
  | "focusAndSelect"
  | "focus"
  | "toggle"
  | "focusNext"
  | "focusPrevious"
  | "selectFocused"
  | "revealFocused"
  | "selectEditor"

/** The Markdown preview's commands (VS Code's `markdown.*`). */
export type MarkdownCommand = "showPreview" | "showPreviewToSide" | "showLockedPreviewToSide" | "showSource" | "toggleLock" | "refresh"

export type GlobalAction =
  | { kind: "save" }
  | { kind: "closeTab" }
  | { kind: "quit" }
  | { kind: "toggleSidebar" }
  | { kind: "focusSideBar" }
  | { kind: "focusEditor" }
  | { kind: "saveAll" }
  | { kind: "closeFind" }
  | { kind: "openKeybindings" }
  | { kind: "openKeybindingsFile" }
  | { kind: "selectTheme" }
  | { kind: "configureLocale" }
  /** VS Code's `type`: inserts `args.text` in the editor. */
  | { kind: "type" }
  | { kind: "nextTab" }
  | { kind: "prevTab" }
  | { kind: "find" }
  | { kind: "replace" }
  | { kind: "findNext" }
  | { kind: "findPrevious" }
  | { kind: "quickOpen" }
  | { kind: "commandPalette" }
  | { kind: "clearCommandHistory" }
  | { kind: "showView"; view: SidebarView }
  | { kind: "openSettingsFile"; scope: SettingsScope }
  | { kind: "agentWorkspace"; page: "chat" | "git" | "provider" | "chats" | "deleteChatLine" | "welcome" | "plan" }
  | { kind: "agentsNew" }
  | { kind: "agentsStop" }
  | { kind: "language"; command: LanguageCommand }
  | { kind: "togglePanel" }
  | { kind: "toggleProblems" }
  | { kind: "toggleTerminal" }
  | { kind: "newTerminal" }
  | { kind: "terminal"; command: TerminalCommand }
  /** Workspaces: Manage Workspace Trust. */
  | { kind: "manageTrust" }
  | { kind: "extensionsInstallVsix" }
  | { kind: "extensionsShowInstalled" }
  | { kind: "extensionsPick"; action: "enable" | "disable" | "uninstall" }
  | { kind: "showOutput" }
  | { kind: "extensionCommand"; command: string }
  | { kind: "remoteConnect" }
  | { kind: "remoteReconnect" }
  | { kind: "remoteClose" }
  /** The picker's own commands: a key for the open picker. */
  | { kind: "pickerKey"; key: "down" | "up" | "return" | "escape" }
  /** `workbench.action.terminal.sendSequence`: `args.text` to the active terminal. */
  | { kind: "terminalSend" }
  /** Run and Debug; the commands are in `debug-commands`. */
  | { kind: "debug"; intent: DebugIntent }
  | { kind: "tasks"; command: TaskCommand }
  | { kind: "snippets"; command: SnippetCommand }
  | { kind: "diff"; command: DiffCommand }
  | { kind: "markdown"; command: MarkdownCommand }
  | { kind: "outline"; command: OutlineCommand }
  | { kind: "breadcrumbs"; command: BreadcrumbsCommand }
  /** Focuses an editor group: 0 the first, 1 the side one. */
  | { kind: "focusGroup"; index: number }

export type EditorAction =
  | { kind: "command"; command: EditorCommand }
  | { kind: "copy"; cut: boolean }
  | { kind: "paste" }

export type ExplorerAction =
  | { kind: "move"; delta: number }
  | { kind: "activate" }
  | { kind: "collapse" }
  | { kind: "toggleFocus" }
  /** A typed char: go to the next file or folder whose name starts with it. */
  | { kind: "type"; text: string }

const PAGE = 10

const command = (command: EditorCommand): EditorAction => ({ kind: "command", command })

/** What a key without a binding does in the editor: Enter breaks the line,
 * with any modifiers no binding took (Ctrl+Enter is a command), and a
 * printable key types itself. Every other editor key is a command with a
 * default binding (commands.ts). */
export function editorAction(k: KeyInput): EditorAction | null {
  if (k.name === "return" || k.name === "enter") return command({ type: "newline" })
  if (k.ctrl || k.meta || k.option) return null
  const text = k.name === "space" ? " " : k.sequence
  return isPrintable(text) ? command({ type: "insert", text }) : null
}

export function explorerAction(k: KeyInput): ExplorerAction | null {
  switch (k.name) {
    case "down":
      return { kind: "move", delta: 1 }
    case "up":
      return { kind: "move", delta: -1 }
    case "pagedown":
      return { kind: "move", delta: PAGE }
    case "pageup":
      return { kind: "move", delta: -PAGE }
    case "home":
      return { kind: "move", delta: -Infinity }
    case "end":
      return { kind: "move", delta: Infinity }
    case "return":
    case "enter":
    case "right":
    case "space":
      return { kind: "activate" }
    case "left":
      return { kind: "collapse" }
    case "escape":
      return { kind: "toggleFocus" }
  }
  if (k.ctrl || k.meta || k.option || k.super) return null
  return isPrintable(k.sequence) && [...k.sequence].length === 1 ? { kind: "type", text: k.sequence } : null
}

export function isPrintable(text: string): boolean {
  // Any C0/C1 control char or DEL means the sequence is a control key.
  return text.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(text)
}
