// Key bindings (VS Code style). Pure functions from a key to an action.

import type { EditorCommand, MotionKind, SettingsScope } from "@vstui/protocol"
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
  | "symbols"
  | "restart"
  | "back"
  | "forward"

/** Commands on the active terminal. */
export type TerminalCommand = "kill" | "next" | "previous" | "clear" | "rename"

export type GlobalAction =
  | { kind: "save" }
  | { kind: "closeTab" }
  | { kind: "quit" }
  | { kind: "toggleSidebar" }
  | { kind: "toggleFocus" }
  | { kind: "nextTab" }
  | { kind: "prevTab" }
  | { kind: "find" }
  | { kind: "replace" }
  | { kind: "findNext" }
  | { kind: "findPrevious" }
  | { kind: "quickOpen" }
  | { kind: "commandPalette" }
  | { kind: "showView"; view: SidebarView }
  | { kind: "openSettingsFile"; scope: SettingsScope }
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
  /** Ctrl+K: the next key completes a chord; see `chordAction`. */
  | { kind: "chord" }
  | { kind: "tasks"; command: TaskCommand }
  | { kind: "snippets"; command: SnippetCommand }

export type EditorAction =
  | { kind: "command"; command: EditorCommand }
  | { kind: "copy"; cut: boolean }
  | { kind: "paste" }

export type ExplorerAction =
  | { kind: "move"; delta: number }
  | { kind: "activate" }
  | { kind: "collapse" }
  | { kind: "toggleFocus" }

const PAGE = 10

const language = (command: LanguageCommand): GlobalAction => ({ kind: "language", command })

export function globalAction(k: KeyInput): GlobalAction | null {
  if (k.name === "f3") return { kind: k.shift ? "findPrevious" : "findNext" }
  if (k.name === "f1") return { kind: "commandPalette" }
  if (k.name === "f12") return language(k.shift ? "references" : "definition")
  if (k.name === "f2" && !k.shift) return language("rename")
  // Ctrl+J toggles the panel only where the terminal tells it from Enter
  // (Kitty protocol): a line feed may also be Shift+Enter.
  // Shift+Alt+F needs the Kitty keyboard protocol: elsewhere it is ESC F.
  if (k.name === "f" && k.shift && (k.meta || k.option) && !k.ctrl) return language("format")
  if (!k.ctrl) return null
  switch (k.name) {
    case "space":
      return language("suggest")
    case "-": // Ctrl+Shift+- needs the Kitty keyboard protocol.
      return language(k.shift ? "forward" : "back")
    case "_": // Ctrl+- without the Kitty keyboard protocol.
      return language("back")
    case "j":
      return { kind: "togglePanel" }
    case "`": // Ctrl+` and Ctrl+Shift+` need the Kitty keyboard protocol; elsewhere Ctrl+` is Ctrl+Space.
      return { kind: k.shift ? "newTerminal" : "toggleTerminal" }
    case "~":
      return k.shift ? { kind: "newTerminal" } : null
    case "m": // Needs the Kitty keyboard protocol; elsewhere Ctrl+M is Enter.
      return k.shift ? { kind: "toggleProblems" } : null
    case "o": // Ctrl+Shift+O needs the Kitty keyboard protocol.
      return k.shift ? language("symbols") : null
    case "k":
      return { kind: "chord" }
    case "s":
      return { kind: "save" }
    case "w":
      return { kind: "closeTab" }
    case "q":
      return { kind: "quit" }
    case "b": // Ctrl+Shift+B needs the Kitty keyboard protocol; elsewhere it is Ctrl+B.
      return k.shift ? { kind: "tasks", command: "build" } : { kind: "toggleSidebar" }
    case "e": // Ctrl+Shift+E needs the Kitty keyboard protocol, as Ctrl+Shift+P does.
      return k.shift ? { kind: "showView", view: "explorer" } : { kind: "toggleFocus" }
    case "pagedown":
      return { kind: "nextTab" }
    case "pageup":
      return { kind: "prevTab" }
    case "f":
      return k.shift ? { kind: "showView", view: "search" } : { kind: "find" }
    case "p": // Without the Kitty keyboard protocol Ctrl+Shift+P arrives as Ctrl+P.
      return { kind: k.shift ? "commandPalette" : "quickOpen" }
    case "g": // Ctrl+Shift+G needs the Kitty keyboard protocol.
      return k.shift ? { kind: "showView", view: "scm" } : null
    case "x": // Ctrl+Shift+X needs the Kitty keyboard protocol; Ctrl+X is cut.
      return k.shift ? { kind: "showView", view: "extensions" } : null
    case "h": // Needs the Kitty keyboard protocol; elsewhere Ctrl+H arrives as Backspace.
      return { kind: "replace" }
    case ",": // Needs the Kitty keyboard protocol.
      return { kind: "showView", view: "settings" }
    case "i": // Ctrl+Alt+I needs the Kitty keyboard protocol; elsewhere Ctrl+I is Tab.
      return k.meta || k.option ? { kind: "showView", view: "agents" } : null
  }
  return null
}

/** Global actions a focused terminal keeps (VS Code's commands to skip
 * the shell, kept small): every other key goes to the shell. */
const TERMINAL_KEEPS = new Set<GlobalAction["kind"]>(["toggleTerminal", "newTerminal", "commandPalette", "togglePanel", "toggleProblems", "quit"])

export function terminalKeeps(action: GlobalAction | null): boolean {
  return action !== null && TERMINAL_KEEPS.has(action.kind)
}

/** The second key of a Ctrl+K chord. */
export function chordAction(k: KeyInput): GlobalAction | null {
  // Ctrl+I arrives as Tab without the Kitty keyboard protocol.
  if ((k.ctrl && k.name === "i") || (k.name === "tab" && !k.shift)) return language("hover")
  return null
}

const command = (command: EditorCommand): EditorAction => ({ kind: "command", command })
const move = (motion: MotionKind, extend: boolean): EditorAction => command({ type: "move", motion, extend })

export function editorAction(k: KeyInput): EditorAction | null {
  const alt = k.meta || k.option
  if (k.ctrl && alt && (k.name === "up" || k.name === "down")) {
    return command({ type: k.name === "up" ? "addCursorAbove" : "addCursorBelow" })
  }
  switch (k.name) {
    case "left":
      return move(alt || k.ctrl ? "wordLeft" : "left", k.shift)
    case "right":
      return move(alt || k.ctrl ? "wordRight" : "right", k.shift)
    case "up":
      return move("up", k.shift)
    case "down":
      return move("down", k.shift)
    case "home":
      return move(k.ctrl ? "docStart" : "lineStart", k.shift)
    case "end":
      return move(k.ctrl ? "docEnd" : "lineEnd", k.shift)
    case "pageup":
      return move("pageUp", k.shift)
    case "pagedown":
      return move("pageDown", k.shift)
    case "return":
    case "enter":
      return command({ type: "newline" })
    case "backspace":
      return command({ type: "backspace" })
    case "delete":
      return command({ type: "deleteForward" })
    case "tab":
      return k.shift ? null : command({ type: "tab" })
    case "escape":
      return command({ type: "collapseCursors" })
  }
  if (k.ctrl) {
    switch (k.name) {
      case "z":
        return command({ type: k.shift ? "redo" : "undo" })
      case "y":
        return command({ type: "redo" })
      case "a":
        return command({ type: "selectAll" })
      case "c":
        return { kind: "copy", cut: false }
      case "x":
        return { kind: "copy", cut: true }
      case "v":
        return { kind: "paste" }
    }
    return null
  }
  // Terminals send option+left/right as ESC b / ESC f.
  if (k.meta && (k.name === "b" || k.name === "f")) {
    return move(k.name === "b" ? "wordLeft" : "wordRight", k.shift)
  }
  if (alt) return null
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
  return null
}

export function isPrintable(text: string): boolean {
  // Any C0/C1 control char or DEL means the sequence is a control key.
  return text.length > 0 && !/[\u0000-\u001f\u007f-\u009f]/.test(text)
}
