import { expect, test } from "bun:test"
import { commandByTitle } from "../src/commands"

test("the preferences commands open the settings view and the settings files", () => {
  expect(commandByTitle("Preferences: Open Settings")).toEqual({
    title: "Preferences: Open Settings",
    keys: "Ctrl+,",
    action: { kind: "showView", view: "settings" },
  })
  expect(commandByTitle("Preferences: Open User Settings (JSON)")?.action).toEqual({ kind: "openSettingsFile", scope: "user" })
  expect(commandByTitle("Preferences: Open Workspace Settings (JSON)")?.action).toEqual({ kind: "openSettingsFile", scope: "workspace" })
})

test("the agents commands open the chat, start a new one and stop the agent", () => {
  expect(commandByTitle("Agents: Open Chat")).toEqual({ title: "Agents: Open Chat", keys: "Ctrl+Alt+I", action: { kind: "showView", view: "agents" } })
  expect(commandByTitle("Agents: New Chat")?.action).toEqual({ kind: "agentsNew" })
  expect(commandByTitle("Agents: Stop")?.action).toEqual({ kind: "agentsStop" })
})

test("the language commands are in the palette, with keys that need the Kitty protocol", () => {
  expect(commandByTitle("Format Document")).toEqual({ title: "Format Document", keys: "Shift+Alt+F", action: { kind: "language", command: "format" } })
  expect(commandByTitle("Developer: Restart Language Server")?.action).toEqual({ kind: "language", command: "restart" })
  expect(commandByTitle("View: Toggle Problems")?.action).toEqual({ kind: "toggleProblems" })
  expect(commandByTitle("Go to Symbol in Editor...")?.keys).toBe("Ctrl+Shift+O")
})

test("the terminal commands have VS Code's titles and keys", () => {
  expect(commandByTitle("View: Toggle Terminal")).toEqual({ title: "View: Toggle Terminal", keys: "Ctrl+`", action: { kind: "toggleTerminal" } })
  expect(commandByTitle("Terminal: Create New Terminal")).toEqual({
    title: "Terminal: Create New Terminal",
    keys: "Ctrl+Shift+`",
    action: { kind: "newTerminal" },
  })
  const terminal = (title: string) => commandByTitle(title)?.action
  expect(terminal("Terminal: Kill the Active Terminal Instance")).toEqual({ kind: "terminal", command: "kill" })
  expect(terminal("Terminal: Focus Next Terminal")).toEqual({ kind: "terminal", command: "next" })
  expect(terminal("Terminal: Focus Previous Terminal")).toEqual({ kind: "terminal", command: "previous" })
  expect(terminal("Terminal: Clear")).toEqual({ kind: "terminal", command: "clear" })
  expect(terminal("Terminal: Rename")).toEqual({ kind: "terminal", command: "rename" })
})
