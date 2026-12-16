// Commands for the command palette. Each runs the same action as its key.

import { fuzzyMatch } from "./fuzzy"
import type { EditorAction, GlobalAction, LanguageCommand, TerminalCommand } from "./keymap"
import type { PickerItem } from "./picker"
import { SNIPPET_COMMANDS } from "./snippets-ui"
import { TASK_COMMANDS } from "./tasks-ui"

/** `id` tells apart commands with one title (extensions'); else the title is the id. */
/** `aliases` are other names the palette finds the command by. */
export type Command = { id?: string; title: string; keys?: string; aliases?: string[]; action: GlobalAction | EditorAction }

const editor = (type: "undo" | "redo" | "selectAll" | "addCursorAbove" | "addCursorBelow"): EditorAction => ({
  kind: "command",
  command: { type },
})

const language = (command: LanguageCommand): GlobalAction => ({ kind: "language", command })
const terminal = (command: TerminalCommand): GlobalAction => ({ kind: "terminal", command })

export const COMMANDS: Command[] = [
  { title: "Go to File", keys: "Ctrl+P", action: { kind: "quickOpen" } },
  { title: "File: Save", keys: "Ctrl+S", action: { kind: "save" } },
  { title: "View: Close Editor", keys: "Ctrl+W", action: { kind: "closeTab" } },
  { title: "View: Next Editor", keys: "Ctrl+PageDown", action: { kind: "nextTab" } },
  { title: "View: Previous Editor", keys: "Ctrl+PageUp", action: { kind: "prevTab" } },
  { title: "View: Toggle Sidebar", keys: "Ctrl+B", action: { kind: "toggleSidebar" } },
  { title: "View: Toggle Sidebar Focus", keys: "Ctrl+E", action: { kind: "toggleFocus" } },
  { title: "View: Show Explorer", keys: "Ctrl+Shift+E", action: { kind: "showView", view: "explorer" } },
  { title: "View: Show Search", keys: "Ctrl+Shift+F", action: { kind: "showView", view: "search" } },
  { title: "View: Show Source Control", keys: "Ctrl+Shift+G", action: { kind: "showView", view: "scm" } },
  { title: "Search: Find in Files", keys: "Ctrl+Shift+F", action: { kind: "showView", view: "search" } },
  { title: "Preferences: Open Settings", keys: "Ctrl+,", action: { kind: "showView", view: "settings" } },
  { title: "Preferences: Open User Settings (JSON)", action: { kind: "openSettingsFile", scope: "user" } },
  { title: "Preferences: Open Workspace Settings (JSON)", action: { kind: "openSettingsFile", scope: "workspace" } },
  { title: "Agents: Open Chat", keys: "Ctrl+Alt+I", action: { kind: "showView", view: "agents" } },
  { title: "Agents: New Chat", action: { kind: "agentsNew" } },
  { title: "Agents: Stop", action: { kind: "agentsStop" } },
  { title: "View: Show Extensions", keys: "Ctrl+Shift+X", action: { kind: "showView", view: "extensions" } },
  { title: "Extensions: Install from VSIX...", action: { kind: "extensionsInstallVsix" } },
  { title: "Extensions: Show Installed Extensions", action: { kind: "extensionsShowInstalled" } },
  { title: "Extensions: Enable Extension", action: { kind: "extensionsPick", action: "enable" } },
  { title: "Extensions: Disable Extension", action: { kind: "extensionsPick", action: "disable" } },
  { title: "Extensions: Uninstall Extension", action: { kind: "extensionsPick", action: "uninstall" } },
  { title: "Output: Show Output Channel...", action: { kind: "showOutput" } },
  { title: "Remote-SSH: Connect to Host...", action: { kind: "remoteConnect" } },
  { title: "Remote-SSH: Reconnect", action: { kind: "remoteReconnect" } },
  { title: "Remote: Close Remote Connection", action: { kind: "remoteClose" } },
  { title: "View: Show Remote Explorer", action: { kind: "showView", view: "remote" } },
  { title: "Find", keys: "Ctrl+F", action: { kind: "find" } },
  { title: "Replace", keys: "Ctrl+H", action: { kind: "replace" } },
  { title: "Find Next", keys: "F3", action: { kind: "findNext" } },
  { title: "Find Previous", keys: "Shift+F3", action: { kind: "findPrevious" } },
  { title: "Edit: Undo", keys: "Ctrl+Z", action: editor("undo") },
  { title: "Edit: Redo", keys: "Ctrl+Y", action: editor("redo") },
  { title: "Edit: Select All", keys: "Ctrl+A", action: editor("selectAll") },
  { title: "Edit: Copy", keys: "Ctrl+C", action: { kind: "copy", cut: false } },
  { title: "Edit: Cut", keys: "Ctrl+X", action: { kind: "copy", cut: true } },
  { title: "Edit: Paste", keys: "Ctrl+V", action: { kind: "paste" } },
  { title: "Edit: Add Cursor Above", keys: "Ctrl+Alt+Up", action: editor("addCursorAbove") },
  { title: "Edit: Add Cursor Below", keys: "Ctrl+Alt+Down", action: editor("addCursorBelow") },
  { title: "Go to Definition", keys: "F12", action: language("definition") },
  { title: "Go to Type Definition", action: language("typeDefinition") },
  { title: "Go to Implementations", action: language("implementation") },
  { title: "Go to References", keys: "Shift+F12", action: language("references") },
  { title: "Go to Symbol in Editor...", keys: "Ctrl+Shift+O", action: language("symbols") },
  { title: "Go Back", keys: "Ctrl+-", action: language("back") },
  { title: "Go Forward", keys: "Ctrl+Shift+-", action: language("forward") },
  { title: "Rename Symbol", keys: "F2", action: language("rename") },
  { title: "Format Document", keys: "Shift+Alt+F", action: language("format") },
  { title: "Trigger Suggest", keys: "Ctrl+Space", action: language("suggest") },
  { title: "Show or Focus Hover", keys: "Ctrl+K Ctrl+I", action: language("hover") },
  { title: "Developer: Restart Language Server", action: language("restart") },
  { title: "Workspaces: Manage Workspace Trust", action: { kind: "manageTrust" } },
  { title: "View: Toggle Panel", keys: "Ctrl+J", action: { kind: "togglePanel" } },
  { title: "View: Toggle Problems", keys: "Ctrl+Shift+M", action: { kind: "toggleProblems" } },
  { title: "View: Toggle Terminal", keys: "Ctrl+`", action: { kind: "toggleTerminal" } },
  { title: "Terminal: Create New Terminal", keys: "Ctrl+Shift+`", action: { kind: "newTerminal" } },
  { title: "Terminal: Kill the Active Terminal Instance", action: terminal("kill") },
  { title: "Terminal: Focus Next Terminal", action: terminal("next") },
  { title: "Terminal: Focus Previous Terminal", action: terminal("previous") },
  { title: "Terminal: Clear", action: terminal("clear") },
  { title: "Terminal: Rename", action: terminal("rename") },
  { title: "Quit", keys: "Ctrl+Q", action: { kind: "quit" } },
  ...TASK_COMMANDS.map((c) => ({ title: c.title, keys: c.keys?.map(displayKey).join(" "), action: { kind: "tasks" as const, command: c.command } })),
  ...SNIPPET_COMMANDS.flatMap((c) => (c.title ? [{ title: c.title, aliases: c.aliases, action: { kind: "snippets" as const, command: c.command } }] : [])),
]

/** `ctrl+shift+b` as the palette shows keys: `Ctrl+Shift+B`. */
function displayKey(key: string): string {
  return key
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join("+")
}

/** Commands that match the query, best first; `extra` are the extensions'. */
export function commandItems(query: string, extra: Command[] = []): PickerItem[] {
  return [...COMMANDS, ...extra].flatMap((command, order) => {
    const match = fuzzyMatch(query, command.title)
    if (match) return [{ command, order, match }]
    // Found by another name: nothing of the title to mark.
    const scores = (command.aliases ?? []).flatMap((alias) => fuzzyMatch(query, alias)?.score ?? [])
    return scores.length ? [{ command, order, match: { score: Math.max(...scores), indices: [] as number[] } }] : []
  })
    .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
    .map(({ command, match }) => ({ id: command.id ?? command.title, label: command.title, labelMatches: match.indices, keys: command.keys }))
}

export function commandByTitle(title: string): Command | undefined {
  return COMMANDS.find((c) => c.title === title)
}

/** The command of a picker item id. */
export function commandById(id: string, extra: Command[] = []): Command | undefined {
  return [...COMMANDS, ...extra].find((c) => (c.id ?? c.title) === id)
}
