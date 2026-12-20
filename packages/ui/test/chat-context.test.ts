import { expect, test } from "bun:test"
import { join } from "node:path"
import { Chat, Conversations } from "../src/agent-workspace"
import { chatContext, restoreChatContext } from "../src/chat-context"
import { ChatHistory } from "../src/chat-history"
import type { MenuHost } from "../src/menu-host"
import type { PickerItem } from "../src/picker"
import { tempDir } from "./temp"

function menu(chat: Chat, fileEnabled = true) {
  let items: PickerItem[] = []
  let title = ""
  let select: (index: number) => Promise<void> = async () => {}
  const context = chatContext(chat)
  const host: MenuHost = {
    pick: (heading, rows, accept) => { title = heading; items = rows; select = accept },
    input: () => { throw Error("unexpected input") },
  }
  context.menu(host, "current.rs", fileEnabled)
  return {
    context,
    title: () => title,
    rows: () => items,
    choose: (label: string) => {
      const index = items.findIndex(item => item.label === label)
      expect(index).toBeGreaterThanOrEqual(0)
      return select(index)
    },
  }
}

test("a live CLI never receives the transcript twice and the active file toggle belongs to one chat", async () => {
  const sessions = new Conversations()
  const chat = sessions.active
  chat.begin(1, "live prompt", "never resend", 1)
  chat.apply(1, { type: "text", text: "working" })
  const { context, choose, rows } = menu(chat)
  expect(rows()[0]?.detail).toContain("current.rs")
  await choose("Restored Messages")
  expect(context.prompt("new prompt")).toBe("new prompt")
  expect(context.summary()).toEqual({ enabled: false, count: 0, first: 0, last: 0, chars: 0 })
  await choose("Include Active File")
  expect(context.includeFile).toBe(false)
  sessions.start("codex")
  expect(chatContext(sessions.active).includeFile).toBe(true)
  await menu(sessions.active, false).choose("Include Active File")
  expect(menu(sessions.active, false).rows()[0]?.detail).toContain("Disabled")
  sessions.cycle(1)
  expect(chatContext(sessions.active).includeFile).toBe(false)
})

test("reopening automatically shares a bounded transcript once and allows opting out", async () => {
  const root = tempDir("vstui-context-")
  const history = new ChatHistory(join(root, "config", "settings.json"), root)
  const sessions = new Conversations()
  const chat = sessions.active
  chat.begin(1, "[secret.png, private.txt]\n문서 수정", "private-context", 0)
  chat.apply(1, { type: "text", text: 'First reply 🌱\n"hello"' })
  chat.apply(1, { type: "tool", name: "private-tool", detail: "private-output" })
  chat.apply(1, { type: "done", ok: true, stopped: false })
  chat.input.set("private-draft")
  history.track(sessions)
  history.flush()
  const restored = new Conversations()
  history.restore(restored)
  const { context, choose, rows, title } = menu(restored.active)
  expect(context.summary()).toMatchObject({ enabled: true, count: 2, first: 1, last: 2 })
  const extended = context.prompt("continue")
  expect(extended).not.toMatch(/secret|private/)
  expect(extended).toContain("문서 수정")
  expect(extended.endsWith("\n\ncontinue")).toBe(true)
  expect(JSON.parse(extended.split("\n")[1]!)).toEqual([
    { role: "user", text: "문서 수정" },
    { role: "assistant", text: 'First reply 🌱\n"hello"' },
  ])
  const chars = [...extended].length - "continue".length
  expect(context.summary().chars).toBe(chars)
  expect(rows()[1]?.detail).toBe("Enabled")
  expect(rows()[2]?.detail).toBe("1–2 · +" + chars)
  await choose("Preview Context")
  expect(title()).toBe("Messages 1–2 · " + chars + " characters")
  expect(rows().map(item => item.label).join(" ")).not.toMatch(/private|secret/)
  await choose(rows()[0]!.label)
  await choose("Restored Messages")
  expect(context.prompt("continue")).toBe("continue")
  await choose("Restored Messages")
  expect(context.prompt("continue")).toBe(extended)
  context.sent()
  expect(context.summary().count).toBe(0)
  expect(context.prompt("again")).toBe("again")
  expect(restored.active.input.text).toBe("private-draft")
})

test("opting out discards the saved session as well as the excerpt, including on the next reopen", async () => {
  const chat = new Chat(1, "codex")
  chat.nativeSession = { provider: "codex", id: "previous", policy: "sandbox-workspace-write" }
  chat.entries.push({ kind: "agent", text: "prior answer" })
  restoreChatContext(chat, "reopen")
  const { context, choose } = menu(chat)
  expect(context.request("next", false, true).resume?.session.id).toBe("previous")
  await choose("Restored Messages")
  expect(context.request("next", false, true)).toEqual({ prompt: "next" })
  chat.begin(1, "next", null, 0)
  context.sent()
  expect(chat.nativeSession).toBeUndefined()
  chat.apply(1, { type: "done", ok: true, stopped: false })
  restoreChatContext(chat, "reopen")
  const prompt = chatContext(chat).request("again", false, true).prompt
  expect(prompt).toContain("next")
  expect(prompt).not.toContain("prior answer")
})

test("only the latest twelve restored messages are included, and clearing the chat forgets consent", async () => {
  const chat = new Chat(1, "claude")
  chat.entries = Array.from({ length: 20 }, (_, i) => ({ kind: "agent", text: "reply-" + (i + 1) + "." }))
  chat.entries.push({ kind: "tool", name: "do not send", detail: "" }, { kind: "error", text: "do not send" })
  restoreChatContext(chat)
  const { context, choose } = menu(chat)
  await choose("Restored Messages")
  expect(context.summary()).toMatchObject({ enabled: true, count: 12, first: 9, last: 20 })
  expect(context.prompt("test")).toContain("reply-9.")
  expect(context.prompt("test")).not.toMatch(/reply-8\.|do not send/)
  chat.clear()
  expect(chatContext(chat).prompt("test")).toBe("test")
})

test("compaction excludes opted-out history and continues from the new summary exactly once", () => {
  const sessions = new Conversations()
  const chat = sessions.active
  chat.entries.push({ kind: "agent", text: "private restored text" })
  restoreChatContext(chat)
  const context = chatContext(chat)
  expect(context.compactPrompt(chat.entries)).toBeUndefined()
  chat.begin(1, "live request", null, 0)
  context.sent()
  const prompt = context.compactPrompt(chat.entries)
  expect(prompt).toContain("live request")
  expect(prompt).not.toContain("private")
  const previous = chat.sessionId
  sessions.continueFromSummary(chat, "handoff")
  expect(chat.sessionId).not.toBe(previous)
  expect(context.prompt("next")).toContain("handoff")
  context.sent()
  expect(context.prompt("again")).toBe("again")
  expect(context.compactPrompt(chat.entries)).not.toContain("live request")
})

test("changing profiles keeps drafts but resets transcript and summary permissions for every new CLI session", async () => {
  const sessions = new Conversations()
  const first = { id: "first", label: "First" }
  const second = { id: "second", label: "Second" }
  sessions.start("codex", first)
  const chat = sessions.active
  chat.options = { model: "private-model", approval: "full" }
  chat.input.set("unsent text")
  chat.customTitle = "Project"
  chat.entries.push({ kind: "agent", text: "private answer" })
  sessions.continueFromSummary(chat, "private summary")
  chat.contextUsage = { used: 20, limit: 100 }
  await menu(chat).choose("Include Active File")
  const id = chat.sessionId
  sessions.switchProvider("codex", first)
  expect(chat.sessionId).toBe(id)
  expect(chatContext(chat).prompt("next")).toContain("private summary")
  sessions.switchProvider("codex", second)
  expect(sessions.active).toBe(chat)
  expect(sessions.chats).toHaveLength(1)
  expect(chat.sessionId).not.toBe(id)
  expect(chat.provider).toBe("Codex · Second")
  expect(chat.contextUsage).toBeUndefined()
  expect(chat.options).toEqual({})
  expect(chat.input.text).toBe("unsent text")
  expect(chat.title()).toBe("Project")
  expect(chat.entries[0]).toMatchObject({ text: "private answer" })
  const { context, choose } = menu(chat)
  expect(context.includeFile).toBe(false)
  expect(context.prompt("next")).toBe("next")
  expect(context.compactPrompt(chat.entries)).toBeUndefined()
  await choose("Restored Messages")
  expect(context.prompt("next")).toContain("private summary")
  sessions.switchProvider("claude")
  expect(chatContext(chat).prompt("next")).toBe("next")
  chat.begin(1, "next", null, 0)
  chatContext(chat).sent()
  expect(chatContext(chat).compactPrompt(chat.entries)).not.toContain("private")
  expect(() => sessions.switchProvider("codex", first)).toThrow("Wait for the agent to finish.")
  expect(chat.providerId).toBe("claude")
  expect(chat.accountId).toBeUndefined()
})

test("very long restored text remains bounded and preserves its newest Unicode and escaped characters", async () => {
  const chat = new Chat(1, "codex")
  chat.entries = [{ kind: "user", text: "earlier", context: null }, { kind: "agent", text: '🌱"\n'.repeat(25_000) + "last" }]
  restoreChatContext(chat)
  const { context, choose } = menu(chat)
  await choose("Restored Messages")
  const prefix = context.prompt("")
  const parsed = JSON.parse(prefix.split("\n")[1]!)
  expect(parsed).toHaveLength(1)
  expect(parsed[0].text.startsWith("…")).toBe(true)
  expect(parsed[0].text.endsWith("last")).toBe(true)
  expect(prefix).not.toContain("�")
  expect([...prefix].length).toBeLessThanOrEqual(12_000)
  expect(context.summary()).toEqual({ enabled: true, first: 2, last: 2, count: 1, chars: [...prefix].length })
})
