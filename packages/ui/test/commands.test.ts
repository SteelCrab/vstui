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

test("the remote commands connect, reconnect, close the connection and show the view", () => {
  expect(commandByTitle("Remote-SSH: Connect to Host...")?.action).toEqual({ kind: "remoteConnect" })
  expect(commandByTitle("Remote-SSH: Reconnect")?.action).toEqual({ kind: "remoteReconnect" })
  expect(commandByTitle("Remote: Close Remote Connection")?.action).toEqual({ kind: "remoteClose" })
  expect(commandByTitle("View: Show Remote Explorer")?.action).toEqual({ kind: "showView", view: "remote" })
})
