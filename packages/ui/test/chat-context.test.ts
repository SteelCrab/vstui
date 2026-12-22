import { expect, test } from "bun:test"
import { join } from "node:path"
import { Chat, Conversations } from "../src/agent-workspace"
import { chatContext, restoreChatContext } from "../src/chat-context"
import { ChatHistory } from "../src/chat-history"
import { tempDir } from "./temp"

test("a live CLI never receives the transcript twice", () => {
  const sessions = new Conversations()
  const chat = sessions.active
  chat.begin(1, "live prompt", "never resend", 1)
  chat.apply(1, { type: "text", text: "working" })
  const context = chatContext(chat)
  expect(context.pending).toBe(false)
  expect(context.prompt("new prompt", chat.entries)).toBe("new prompt")
})

test("reopening always shares a bounded transcript with the first request only", () => {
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
  const context = chatContext(restored.active)
  expect(context.pending).toBe(true)
  const extended = context.prompt("continue")
  expect(extended).not.toMatch(/secret|private/)
  expect(extended.endsWith("\n\ncontinue")).toBe(true)
  expect(JSON.parse(extended.split("\n")[1]!)).toEqual([
    { role: "user", text: "문서 수정" },
    { role: "assistant", text: 'First reply 🌱\n"hello"' },
  ])
  context.sent()
  expect(context.pending).toBe(false)
  expect(context.prompt("again")).toBe("again")
  expect(restored.active.input.text).toBe("private-draft")
})

test("a reopened chat resumes its saved session and keeps the transcript as the fallback", () => {
  const chat = new Chat(1, "codex")
  chat.nativeSession = { provider: "codex", id: "previous", policy: "sandbox-workspace-write" }
  chat.entries.push({ kind: "agent", text: "prior answer" })
  restoreChatContext(chat)
  const context = chatContext(chat)
  const request = context.request("next", false, true)
  expect(request.prompt).toBe("next")
  expect(request.resume?.session.id).toBe("previous")
  expect(request.resume?.fallback).toContain("prior answer")
  expect(context.request("next", false, false).prompt).toContain("prior answer")
  context.sent()
  expect(context.request("again", false, true)).toEqual({ prompt: "again" })
})

test("only the latest twelve restored messages are included, and clearing the chat forgets them", () => {
  const chat = new Chat(1, "claude")
  chat.entries = Array.from({ length: 20 }, (_, i) => ({ kind: "agent", text: "reply-" + (i + 1) + "." }))
  chat.entries.push({ kind: "tool", name: "do not send", detail: "" }, { kind: "error", text: "do not send" })
  restoreChatContext(chat)
  const context = chatContext(chat)
  expect(context.prompt("test")).toContain("reply-9.")
  expect(context.prompt("test")).not.toMatch(/reply-8\.|do not send/)
  chat.clear()
  expect(chatContext(chat).pending).toBe(false)
  expect(chatContext(chat).prompt("test")).toBe("test")
})

test("compaction includes restored history and continues from the new summary exactly once", () => {
  const sessions = new Conversations()
  const chat = sessions.active
  chat.entries.push({ kind: "agent", text: "restored text" })
  restoreChatContext(chat)
  const context = chatContext(chat)
  expect(context.compactPrompt(chat.entries)).toContain("restored text")
  chat.begin(1, "live request", null, 0)
  context.sent()
  const prompt = context.compactPrompt(chat.entries)
  expect(prompt).toContain("restored text")
  expect(prompt).toContain("live request")
  const previous = chat.sessionId
  sessions.continueFromSummary(chat, "handoff")
  expect(chat.sessionId).not.toBe(previous)
  expect(context.prompt("next")).toContain("handoff")
  context.sent()
  expect(context.prompt("again")).toBe("again")
  expect(context.compactPrompt(chat.entries)).not.toContain("live request")
})

test("changing profiles keeps drafts and gives every new CLI session the recent messages once", () => {
  const sessions = new Conversations()
  const first = { id: "first", label: "First" }
  const second = { id: "second", label: "Second" }
  sessions.start("codex", first)
  const chat = sessions.active
  chat.options = { model: "private-model", approval: "full" }
  chat.input.set("unsent text")
  chat.customTitle = "Project"
  chat.entries.push({ kind: "agent", text: "earlier answer" })
  sessions.continueFromSummary(chat, "handoff summary")
  chat.contextUsage = { used: 20, limit: 100 }
  const id = chat.sessionId
  sessions.switchProvider("codex", first)
  expect(chat.sessionId).toBe(id)
  expect(chatContext(chat).prompt("next")).toContain("handoff summary")
  sessions.switchProvider("codex", second)
  expect(sessions.active).toBe(chat)
  expect(sessions.chats).toHaveLength(1)
  expect(chat.sessionId).not.toBe(id)
  expect(chat.provider).toBe("Codex · Second")
  expect(chat.contextUsage).toBeUndefined()
  expect(chat.options).toEqual({})
  expect(chat.input.text).toBe("unsent text")
  expect(chat.title()).toBe("Project")
  expect(chat.entries[0]).toMatchObject({ text: "earlier answer" })
  expect(chatContext(chat).pending).toBe(true)
  expect(chatContext(chat).prompt("next")).toContain("handoff summary")
  expect(chatContext(chat).compactPrompt(chat.entries)).toContain("handoff summary")
  sessions.switchProvider("claude")
  expect(chatContext(chat).prompt("next")).toContain("handoff summary")
  chat.begin(1, "next", null, 0)
  chatContext(chat).sent()
  expect(chatContext(chat).prompt("again")).toBe("again")
  sessions.switchProvider("codex", first)
  expect(chat.running?.previousProfile).toEqual({ providerId: "claude", accountId: undefined })
  expect(chat.providerId).toBe("codex")
  expect(chat.accountId).toBe(first.id)
  expect(() => sessions.switchProvider("codex", second)).toThrow("Wait for the agent to finish.")
  sessions.switchProvider("claude")
  expect(chat.running?.previousProfile?.providerId).toBe("claude")
  expect(chat.nativeSession).toBeUndefined()
})

test("very long restored text remains bounded and preserves its newest Unicode and escaped characters", () => {
  const chat = new Chat(1, "codex")
  chat.entries = [{ kind: "user", text: "earlier", context: null }, { kind: "agent", text: '🌱"\n'.repeat(25_000) + "last" }]
  restoreChatContext(chat)
  const prefix = chatContext(chat).prompt("")
  const parsed = JSON.parse(prefix.split("\n")[1]!)
  expect(parsed).toHaveLength(1)
  expect(parsed[0].text.startsWith("…")).toBe(true)
  expect(parsed[0].text.endsWith("last")).toBe(true)
  expect(prefix).not.toContain("�")
  expect([...prefix].length).toBeLessThanOrEqual(12_000)
})
