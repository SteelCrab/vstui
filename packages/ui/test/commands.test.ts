import { expect, test } from "bun:test"
import { commandById, commandByTitle, commandItems } from "../src/commands"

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
  expect(commandByTitle("Workspaces: Manage Workspace Trust")?.action).toEqual({ kind: "manageTrust" })
})

test("the extensions commands", () => {
  expect(commandByTitle("View: Show Extensions")).toEqual({ title: "View: Show Extensions", keys: "Ctrl+Shift+X", action: { kind: "showView", view: "extensions" } })
  expect(commandByTitle("Extensions: Install from VSIX...")?.action).toEqual({ kind: "extensionsInstallVsix" })
  expect(commandByTitle("Extensions: Show Installed Extensions")?.action).toEqual({ kind: "extensionsShowInstalled" })
  expect(commandByTitle("Extensions: Enable Extension")?.action).toEqual({ kind: "extensionsPick", action: "enable" })
  expect(commandByTitle("Extensions: Disable Extension")?.action).toEqual({ kind: "extensionsPick", action: "disable" })
  expect(commandByTitle("Extensions: Uninstall Extension")?.action).toEqual({ kind: "extensionsPick", action: "uninstall" })
  expect(commandByTitle("Output: Show Output Channel...")?.action).toEqual({ kind: "showOutput" })
})

test("extension commands join the palette by their own ids", () => {
  const extra = [{ id: "ext:hello.say", title: "Hello: Say Hello", action: { kind: "extensionCommand" as const, command: "hello.say" } }]
  const items = commandItems("say hello", extra)
  expect(items[0]).toMatchObject({ id: "ext:hello.say", label: "Hello: Say Hello" })
  expect(commandById("ext:hello.say", extra)?.action).toEqual({ kind: "extensionCommand", command: "hello.say" })
  expect(commandById("File: Save", extra)?.action).toEqual({ kind: "save" })
})

test("the remote commands connect, reconnect, close the connection and show the view", () => {
  expect(commandByTitle("Remote-SSH: Connect to Host...")?.action).toEqual({ kind: "remoteConnect" })
  expect(commandByTitle("Remote-SSH: Reconnect")?.action).toEqual({ kind: "remoteReconnect" })
  expect(commandByTitle("Remote: Close Remote Connection")?.action).toEqual({ kind: "remoteClose" })
  expect(commandByTitle("View: Show Remote Explorer")?.action).toEqual({ kind: "showView", view: "remote" })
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

test("Configure User Snippets finds Snippets: Configure Snippets", () => {
  const labels = commandItems("configure user snippets").map((i) => i.label)
  expect(labels[0]).toBe("Snippets: Configure Snippets")
  expect(commandItems("configure snippets")[0]?.labelMatches.length).toBeGreaterThan(0)
})
