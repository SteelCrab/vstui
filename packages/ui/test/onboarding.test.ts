import { ImageRenderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { expect, test } from "bun:test"
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { App } from "../src/app"
import { Onboarding } from "../src/onboarding"
import { iconSet } from "../src/panels"
import { tempDir } from "./temp"

test("first-run steps, completion and replay stay local and never replace existing preferences", () => {
  const config = join(tempDir("vstui-welcome-"), "config")
  const guide = new Onboarding(config)
  expect(guide.item("Claude", false)).toBeUndefined()
  expect(guide.item("Claude", true)?.progress).toBe("1/4")
  expect(guide.next()).toBe("projects")
  expect(guide.next()).toBe("modelOptions")
  expect(guide.item("Codex", true)?.title).toContain("Codex")
  guide.previous()
  expect(guide.item("Codex", true)?.progress).toBe("2/4")
  guide.next()
  expect(guide.next()).toBe("chat")
  expect(guide.next()).toBe("slash")
  expect(guide.item("Codex", true)).toBeUndefined()
  const marker = join(config, "onboarding.json")
  expect(statSync(marker).mode & 0o777).toEqual(0o600)
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ version: 1, dismissed: true })
  const restored = new Onboarding(config)
  expect(restored.item("Claude", true)).toBeUndefined()
  restored.open()
  expect(restored.item("Claude", false)?.progress).toBe("1/4")
  const existing = tempDir("vstui-existing-")
  writeFileSync(join(existing, "settings.json"), "{}")
  expect(new Onboarding(existing).item("Claude", true)).toBeUndefined()
  const link = join(existing, "link")
  symlinkSync(config, link)
  expect(new Onboarding(link).item("Claude", true)).toBeUndefined()
})

test("automatic project and update files do not suppress onboarding before dismissal", () => {
  const config = tempDir("vstui-welcome-")
  writeFileSync(join(config, "projects.json"), "[]")
  writeFileSync(join(config, "update-check.json"), "{}")
  const guide = new Onboarding(config)
  expect(guide.item("Claude", true)?.progress).toBe("1/4")
  guide.close()
  expect(new Onboarding(config).item("Claude", true)).toBeUndefined()
  expect(readFileSync(join(config, "projects.json"), "utf8")).toBe("[]")
  expect(readFileSync(join(config, "update-check.json"), "utf8")).toBe("{}")
})

test("the local guide appears without taking focus and reopens with /welcome and Settings", async () => {
  const localFolder = tempDir("vstui-welcome-project-")
  const config = tempDir("vstui-welcome-config-")
  const screen = await createTestRenderer({ width: 104, height: 30, exitOnCtrlC: false })
  const app = new App(screen.renderer, {
    serverBinary: join(import.meta.dir, "../../../target/debug/vstui-server"), localFolder,
    env: { HOME: tempDir("vstui-welcome-home-"), VSTUI_CONFIG_DIR: config, VSTUI_NO_DEFAULT_LANGUAGE_SERVERS: "1" },
    extensions: false, logDir: tempDir("vstui-welcome-logs-"), onQuit: () => {},
  })
  async function frame(contains: string, absent?: string) {
    for (let i = 0; i < 100; i++) {
      await screen.renderOnce()
      const value = screen.captureCharFrame()
      if (value.includes(contains) && (!absent || !value.includes(absent))) return value
      await Bun.sleep(10)
    }
    throw new Error("Expected " + contains + " in\n" + screen.captureCharFrame())
  }
  async function click(step: string, button: string) {
    const rows = (await frame(step)).split("\n")
    const y = rows.findIndex(row => row.includes(step))
    const x = rows[y]!.indexOf(button)
    expect(x).toBeGreaterThan(0)
    await screen.mockMouse.click(x, y)
  }
  try {
    await app.start({ kind: "local" })
    await click("1/4", "›")
    await click("2/4", "‹")
    await click("1/4", "×")
    await frame("Chats")
    expect(existsSync(join(config, "onboarding.json"))).toBe(true)
    await screen.mockInput.typeText("/welcome")
    await frame("Getting Started")
    screen.mockInput.pressEnter()
    await click("1/4", "Open Folder")
    await frame("Projects")
    screen.mockInput.pressEscape()
    await frame("2/4", "Projects")
    await click("2/4", "Model Options")
    await frame("Search models and agents")
    screen.mockInput.pressEscape()
    await frame("3/4", "Search models and agents")
    await click("3/4", "›")
    await click("4/4", "Show All Commands")
    await frame("/new")
    screen.mockInput.pressEscape()
    await frame("Chats", "/new")
    await screen.mockInput.typeText("Current draft")
    expect(await frame("Current draft")).not.toContain("1/4")
    await click("⚙", "⚙")
    await click("Getting Started", "Getting Started")
    expect(await frame("1/4")).toContain("Current draft")
    screen.resize(38, 15)
    expect(await frame("Open Folder", "/projects")).toContain("1/4")
    screen.resize(104, 30)
    await frame("/projects")
    await click("1/4", "›")
    await click("2/4", "Model Options")
    await frame("Search models and agents")
    screen.mockInput.pressEscape()
    await frame("3/4", "Search models and agents")
    await click("3/4", "›")
    await click("4/4", "Show All Commands")
    await frame("/new")
    screen.mockInput.pressEscape()
    await frame("Current draft", "/new")
    await screen.mockInput.typeText(" preserved")
    expect(await frame("Current draft preserved")).not.toContain("4/4")
  } finally {
    await app.quit()
    await screen.dispose()
  }
})

test("the Kitty guide shares the cell hit targets and leaves the composer usable", async () => {
  const screen = await createTestRenderer({ width: 88, height: 25 })
  try {
    setRendererCapabilities(screen.renderer, { kitty_graphics: true })
    const sessions = new Conversations()
    sessions.onboarding = new Onboarding(tempDir("vstui-guide-"))
    const actions: WorkspaceAction[] = []
    const chat = new ChatWorkspace(screen.renderer, sessions, iconSet(undefined), action => actions.push(action))
    chat.visible = chat.hasFocus = true
    screen.renderer.root.add(chat)
    await screen.renderOnce()
    await screen.renderOnce()
    const guide = chat.getChildren().find((child): child is ImageRenderable =>
      child instanceof ImageRenderable && child.height === 2 && child.width === 68 && !!child.source)
    expect(guide).toBeDefined()
    await screen.mockMouse.click(guide!.x + 7, guide!.y)
    await screen.mockMouse.click(guide!.x + guide!.width - 6, guide!.y + 1)
    await screen.mockMouse.click(guide!.x + guide!.width - 2, guide!.y)
    expect(actions).toEqual(["guideUse", "guideNext", "guideClose"])
    sessions.active.input.set("unfinished")
    await screen.renderOnce()
    expect(guide?.source).toBeUndefined()
    sessions.active.input.set("one\ntwo\nthree\nfour")
    sessions.onboarding.open()
    await screen.renderOnce()
    await screen.renderOnce()
    expect(guide?.source).toBeDefined()
    expect(guide!.y + guide!.height).toBeLessThan(screen.renderer.getCursorState().y)
    expect(sessions.active.input.text).toBe("one\ntwo\nthree\nfour")
  } finally {
    await screen.dispose()
  }
})
