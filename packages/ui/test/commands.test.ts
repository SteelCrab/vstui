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
