import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { Conversations, type Chat, type WorkspaceAction } from "../src/agent-workspace"
import { ChatTabs } from "../src/chat-tabs"

let active: TestRendererSetup | null = null
afterEach(async () => {
  await active?.dispose()
  active = null
})

async function setup() {
  const t = await createTestRenderer({ width: 100, height: 4 })
  active = t
  const sessions = new Conversations()
  const actions: WorkspaceAction[] = []
  const tabs = new ChatTabs(t.renderer, action => actions.push(action))
  t.renderer.root.add(tabs)
  async function render(other?: Chat) {
    tabs.sync(sessions.chats, sessions.active, other)
    await t.renderOnce()
    return t.captureCharFrame().split("\n")[0]!
  }
  return { t, sessions, actions, render }
}

function finish(chat: Chat, title: string) {
  chat.begin(1, title, null, 0)
  chat.apply(1, { type: "done", ok: true, stopped: false })
}

test("a one-row blank strip offers new and split actions with no extra title", async () => {
  const { t, render, actions } = await setup()
  const line = await render()
  expect(line.replace(/\s/g, "")).toBe("+◫")
  await t.mockMouse.click(line.indexOf("+"), 0)
  await t.mockMouse.click(line.indexOf("◫"), 0)
  expect(actions).toEqual(["new", "split"])
})

test("tabs select the correct chat, keep drafts private and close only the focused tab", async () => {
  const { t, sessions, actions, render } = await setup()
  const first = sessions.active
  first.input.set("unsent secret")
  sessions.start()
  const second = sessions.active
  finish(second, "Search results")
  const line = await render(first)
  expect(line).toContain("Search results")
  expect(line).toContain("New Chat")
  expect(line).not.toContain("secret")
  expect(line.match(/×/g)).toHaveLength(1)
  await t.mockMouse.click(line.indexOf("New Chat"), 0)
  await t.mockMouse.click(line.indexOf("×"), 0)
  await t.mockMouse.click(line.indexOf("▣"), 0)
  await t.mockMouse.click(line.indexOf("▾"), 0)
  expect(actions).toEqual([first, "closeChat", "unsplit", "tabs"])
  second.begin(2, "continue", null, 0)
  expect(await render(first)).not.toContain("×")
})

test("narrow strips keep the active title and use separate cells for controls while cycling", async () => {
  const { t, sessions, actions, render } = await setup()
  for (let i = 0; i < 12; i++) {
    if (i > 0) sessions.start()
    finish(sessions.active, "Tab" + i)
  }
  t.resize(18, 4)
  sessions.cycle(-1)
  const line = await render()
  expect(line).toContain("Tab0")
  for (const glyph of ["×", "+", "◫", "▾"]) await t.mockMouse.click(line.indexOf(glyph), 0)
  expect(actions).toEqual(["closeChat", "new", "split", "tabs"])
  sessions.cycle(1)
  expect(await render()).toContain("Tab11")
  sessions.cycle(6)
  expect(await render()).toContain("Tab5")
  t.resize(8, 4)
  expect(await render()).toContain("Tab5")
})

test("force creates an empty split, closing preserves running work and the last account remains selected", () => {
  const sessions = new Conversations()
  const first = sessions.active
  sessions.start("codex", { id: "home", label: "Home" }, true)
  const second = sessions.active
  expect(sessions.chats).toHaveLength(2)
  first.begin(1, "working", null, 0)
  expect(sessions.close(first)).toBe(false)
  first.apply(1, { type: "done", ok: true, stopped: false })
  expect(sessions.close(first)).toBe(true)
  expect(sessions.active).toBe(second)
  expect(sessions.close(first)).toBe(false)
  second.input.set("discard")
  expect(sessions.close(second)).toBe(true)
  expect(sessions.chats).toHaveLength(1)
  expect(sessions.active).not.toBe(second)
  expect(sessions.active.accountId).toBe("home")
  expect(sessions.active.provider).toBe("Codex · Home")
  expect(sessions.active.input.text).toBe("")
})
