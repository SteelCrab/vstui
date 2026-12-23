import { ImageRenderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { expect, test } from "bun:test"
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { App } from "../src/app"
import { guideLayout, type GuidePart } from "../src/guide-card"
import { setMessages } from "../src/l10n"
import { useLocale } from "../src/locale"
import { Onboarding, type GuideItem } from "../src/onboarding"
import { width } from "../src/draw"
import { iconSet } from "../src/panels"
import { tempDir } from "./temp"

test("first-run steps, completion and replay stay local and never replace existing preferences", () => {
  const config = join(tempDir("vstui-welcome-"), "config")
  const guide = new Onboarding(config)
  expect(guide.item("Claude", false)).toBeUndefined()
  expect(guide.item("Claude", true)).toEqual({
    title: "Open Folder", detail: "Choose the folder that the agent can read and edit.", key: "/projects",
    index: 0, count: 4, first: true, last: false,
  })
  expect(guide.next()).toBe("projects")
  expect(guide.next()).toBe("modelOptions")
  expect(guide.item("Codex", true)?.title).toContain("Codex")
  expect(guide.item("Codex", true)?.key).toBeUndefined()
  guide.previous()
  expect(guide.item("Codex", true)?.index).toBe(1)
  guide.show(3)
  expect(guide.item("Codex", true)).toMatchObject({ index: 3, last: true })
  guide.show(4)
  guide.show(-1)
  expect(guide.item("Codex", true)?.index).toBe(3)
  guide.show(2)
  expect(guide.next()).toBe("chat")
  expect(guide.next()).toBe("slash")
  expect(guide.item("Codex", true)).toBeUndefined()
  const marker = join(config, "onboarding.json")
  expect(statSync(marker).mode & 0o777).toEqual(0o600)
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ version: 1, dismissed: true })
  const restored = new Onboarding(config)
  restored.show(1)
  expect(restored.item("Claude", true)).toBeUndefined()
  restored.open()
  expect(restored.item("Claude", false)?.index).toBe(0)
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
  expect(guide.item("Claude", true)?.index).toBe(0)
  guide.close()
  expect(new Onboarding(config).item("Claude", true)).toBeUndefined()
  expect(readFileSync(join(config, "projects.json"), "utf8")).toBe("[]")
  expect(readFileSync(join(config, "update-check.json"), "utf8")).toBe("{}")
})

function step(index: number): GuideItem {
  return {
    title: "Model Options", detail: "Choose which agent and model answer your requests.", key: index < 2 ? "/model" : undefined,
    index, count: 4, first: index === 0, last: index === 3,
  }
}

/** The parts of one row never overlap and stay inside the card. */
function expectFits(parts: GuidePart[], cells: number): void {
  for (const row of [0, 2]) {
    const sorted = parts.filter(part => part.row === row).sort((a, b) => a.x - b.x)
    for (const [i, part] of sorted.entries()) {
      expect(part.x).toBeGreaterThanOrEqual(0)
      expect(part.x + part.cells).toBeLessThanOrEqual(cells)
      expect(width(part.label)).toBeLessThanOrEqual(part.cells - 2)
      if (i) expect(part.x).toBeGreaterThan(sorted[i - 1]!.x + sorted[i - 1]!.cells - 1)
    }
  }
}

test("every choice on the guide card says what it does, and the card fits narrow widths", () => {
  const wide = guideLayout(step(1), 68, true)
  expect(wide.parts.filter(part => part.kind !== "step").map(part => [part.label, part.action])).toEqual([
    ["Close guide ×", "guideClose"], ["Try it ↵", "guideUse"], ["Skip →", "guideNext"], ["← Back", "guideBack"],
  ])
  expect(wide.parts.filter(part => part.kind === "step").map(part => [part.label, part.action, !!part.current])).toEqual([
    ["1", { guideStep: 0 }, false], ["2", { guideStep: 1 }, true], ["3", { guideStep: 2 }, false], ["4", { guideStep: 3 }, false],
  ])
  expect(wide.hint?.label).toBe("or type /model")
  expect(wide.detail).toBe("Choose which agent and model answer your requests.")
  // The first step has nothing to go back to; the last one finishes the guide.
  expect(guideLayout(step(0), 68, true).parts.some(part => part.action === "guideBack")).toBe(false)
  const last = guideLayout(step(3), 68, true).parts.filter(part => part.kind === "button")
  expect(last.map(part => [part.label, part.action])).toEqual([["Finish", "guideClose"], ["← Back", "guideBack"]])
  // Enter is offered only while it works: under an empty message box.
  expect(guideLayout(step(1), 68, false).parts.find(part => part.kind === "primary")?.label).toBe("Try it")
  // Narrow cards drop the step list, then the hints, and keep the main action's words.
  const narrow = guideLayout(step(1), 34, true)
  expect(narrow.parts.some(part => part.kind === "step")).toBe(false)
  expect(narrow.parts.find(part => part.kind === "primary")?.label).toBe("Try it ↵")
  try {
    for (const locale of ["en", "ko", "de"]) {
      useLocale(locale)
      for (let cells = 26; cells <= 68; cells++) {
        for (const index of [0, 1, 2, 3]) {
          for (const keys of [true, false]) {
            const card = guideLayout(step(index), cells, keys)
            expectFits(card.parts, cells)
            const close = card.parts.find(part => part.kind === "close")!
            expect(2 + width(card.title)).toBeLessThan(close.x)
            if (card.hint) expect(card.hint.x + width(card.hint.label)).toBeLessThan(close.x)
            expect(width(card.detail)).toBeLessThanOrEqual(cells - 4)
            expect(card.parts.filter(part => part.kind === "primary")).toHaveLength(1)
          }
        }
      }
    }
    useLocale("ko")
    expect(guideLayout(step(2), 26, true).parts.find(part => part.kind === "primary")?.label).toBe("해 보기")
  } finally {
    setMessages("en", {})
  }
})

test("the local guide appears without taking focus and reopens with /welcome and Settings", async () => {
  const localFolder = tempDir("vstui-welcome-project-")
  const config = tempDir("vstui-welcome-config-")
  const screen = await createTestRenderer({ width: 104, height: 30, exitOnCtrlC: false })
  const app = new App(screen.renderer, {
    serverBinary: join(import.meta.dir, "../../../target/debug/vstui-server"), localFolder,
    // No agent on PATH: the model menu asks every CLI it finds.
    env: { HOME: tempDir("vstui-welcome-home-"), VSTUI_CONFIG_DIR: config, VSTUI_NO_DEFAULT_LANGUAGE_SERVERS: "1", PATH: "/usr/bin:/bin" },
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
  async function click(row: string, button: string) {
    const rows = (await frame(row)).split("\n")
    const y = rows.findIndex(line => line.includes(row))
    const x = rows[y]!.indexOf(button)
    expect(x).toBeGreaterThan(0)
    await screen.mockMouse.click(x, y)
  }
  try {
    await app.start({ kind: "local" })
    const first = await frame("Close guide ×")
    expect(first).toContain("Open Folder  or type /projects")
    expect(first).toContain("Choose the folder that the agent can read and edit.")
    expect(first).toContain("Skip →   Try it ↵")
    expect(first).not.toContain("← Back")
    await click("Skip →", "Skip →")
    await frame("Model Options  or type /model")
    await click("← Back", "← Back")
    await frame("Open Folder  or type /projects")
    await click("Try it", "3")
    await frame("Type a request in the message box and press Enter to send it.")
    await click("Close guide", "Close guide")
    await frame("Guide closed. Type /welcome to open it again.", "Close guide")
    expect(existsSync(join(config, "onboarding.json"))).toBe(true)
    await screen.mockInput.typeText("/welcome")
    await frame("Getting Started")
    screen.mockInput.pressEnter()
    await frame("Open Folder  or type /projects")
    await click("Try it", "Try it")
    await frame("Projects")
    screen.mockInput.pressEscape()
    await frame("Model Options  or type /model", "Projects")
    await click("Try it", "Try it")
    await frame("Model ID")
    screen.mockInput.pressEscape()
    await frame("Type a request in the message box", "Model ID")
    await click("Skip →", "Skip →")
    expect(await frame("Show All Commands")).toContain("Finish")
    await click("Try it", "Try it")
    await frame("/new")
    screen.mockInput.pressEscape()
    await frame("Chats", "/new")
    await screen.mockInput.typeText("Current draft")
    expect(await frame("Current draft")).not.toContain("Close guide")
    await click("⚙", "⚙")
    await click("General", "General")
    await click("Getting Started", "Getting Started")
    // Enter sends the draft, so the replayed guide does not offer it.
    const replay = await frame("Close guide ×")
    expect(replay).toContain("Current draft")
    expect(replay).toContain("Try it")
    expect(replay).not.toContain("Try it ↵")
    screen.resize(38, 15)
    const narrow = await frame("Open Folder", "or type")
    expect(narrow).toContain("Skip →")
    expect(narrow).toContain("Try it")
    screen.resize(104, 30)
    await frame("or type /projects")
    await click("Skip →", "Skip →")
    await frame("Model Options  or type /model")
    await click("Try it", "Try it")
    await frame("Model ID")
    screen.mockInput.pressEscape()
    await frame("Type a request in the message box", "Model ID")
    await click("Skip →", "Skip →")
    await frame("Show All Commands")
    await click("Try it", "Try it")
    await frame("/new")
    screen.mockInput.pressEscape()
    await frame("Current draft", "/new")
    await screen.mockInput.typeText(" preserved")
    expect(await frame("Current draft preserved")).not.toContain("Close guide")
  } finally {
    await app.quit()
    await screen.dispose()
  }
})

test("the guide takes Enter, the arrows and Escape only under an empty message box", async () => {
  const config = tempDir("vstui-guide-keys-config-")
  const screen = await createTestRenderer({ width: 104, height: 30, exitOnCtrlC: false })
  const app = new App(screen.renderer, {
    serverBinary: join(import.meta.dir, "../../../target/debug/vstui-server"), localFolder: tempDir("vstui-guide-keys-project-"),
    // No agent on PATH: no key here may reach one.
    env: { HOME: tempDir("vstui-guide-keys-home-"), VSTUI_CONFIG_DIR: config, VSTUI_NO_DEFAULT_LANGUAGE_SERVERS: "1", PATH: "/usr/bin:/bin" },
    extensions: false, logDir: tempDir("vstui-guide-keys-logs-"), onQuit: () => {},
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
  try {
    await app.start({ kind: "local" })
    await frame("Open Folder  or type /projects")
    screen.mockInput.pressArrow("left")
    screen.mockInput.pressArrow("right")
    await frame("Model Options  or type /model")
    screen.mockInput.pressArrow("left")
    await frame("Open Folder  or type /projects")
    screen.mockInput.pressArrow("right")
    screen.mockInput.pressArrow("right")
    screen.mockInput.pressArrow("right")
    await frame("Show All Commands")
    // The last step ends only by a named choice: the right arrow does nothing there.
    screen.mockInput.pressArrow("right")
    screen.mockInput.pressArrow("left")
    await frame("Type a request in the message box")
    expect(existsSync(join(config, "onboarding.json"))).toBe(false)
    // A draft hides the first-run guide, and the arrows move the cursor again.
    await screen.mockInput.typeText("ab")
    screen.mockInput.pressArrow("left")
    await screen.mockInput.typeText("c")
    expect(await frame("acb")).not.toContain("Close guide")
    screen.mockInput.pressArrow("right")
    for (let i = 0; i < 3; i++) screen.mockInput.pressBackspace()
    await frame("Type a request in the message box")
    screen.mockInput.pressArrow("left")
    screen.mockInput.pressArrow("left")
    await frame("Open Folder  or type /projects")
    // Enter tries the step. The open picker keeps its own Escape.
    screen.mockInput.pressEnter()
    await frame("Projects")
    screen.mockInput.pressEscape()
    await frame("Model Options  or type /model", "Projects")
    screen.mockInput.pressEscape()
    await frame("Guide closed. Type /welcome to open it again.", "Close guide")
    expect(existsSync(join(config, "onboarding.json"))).toBe(true)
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
      child instanceof ImageRenderable && child.height === 3 && child.width === 68 && !!child.source)
    expect(guide).toBeDefined()
    expect(chat.guide).toEqual({ first: true, last: false })
    const card = guideLayout(sessions.onboarding.item(sessions.active.provider, true)!, 68, true)
    for (const part of card.parts) await screen.mockMouse.click(guide!.x + part.x + 1, guide!.y + part.row)
    expect(actions).toEqual(card.parts.map(part => part.action))
    expect(actions).toContainEqual({ guideStep: 2 })
    sessions.active.input.set("unfinished")
    await screen.renderOnce()
    expect(guide?.source).toBeUndefined()
    expect(chat.guide).toBeUndefined()
    sessions.active.input.set("one\ntwo\nthree\nfour")
    sessions.onboarding.open()
    await screen.renderOnce()
    await screen.renderOnce()
    expect(guide?.source).toBeDefined()
    expect(chat.guide).toBeUndefined()
    expect(guide!.y + guide!.height).toBeLessThan(screen.renderer.getCursorState().y)
    expect(sessions.active.input.text).toBe("one\ntwo\nthree\nfour")
  } finally {
    await screen.dispose()
  }
})
