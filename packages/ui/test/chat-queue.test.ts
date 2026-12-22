import { expect, test } from "bun:test"
import { Chat, Conversations } from "../src/agent-workspace"
import { nextQueuedChat } from "../src/chat-queue"

function submit(chat: Chat, order: number) {
  chat.queue.submit(chat, {
    prompt: chat.input.text, options: { ...chat.options }, files: chat.files.copy(), images: chat.images.copy(),
    provider: chat.providerId, accountId: chat.accountId, bufferId: null,
  }, order)
}

test("a queue belongs to its chat even after selecting a different tab", () => {
  const sessions = new Conversations()
  const first = sessions.active
  first.input.set("follow-up")
  submit(first, 1)
  expect(first.hasDraft).toBe(true)
  expect(() => sessions.switchProvider("codex")).toThrow("queued messages")
  sessions.start()
  const second = sessions.active
  expect(first).not.toBe(second)
  second.input.set("other")
  submit(second, 2)
  expect(nextQueuedChat(sessions.chats)).toBe(first)
  expect(nextQueuedChat(sessions.chats, first)).toBe(second)
  first.queue.paused = true
  expect(nextQueuedChat(sessions.chats)).toBe(second)
  second.clear()
  expect(nextQueuedChat(sessions.chats)).toBeUndefined()
  expect(first.queue.items[0]?.prompt).toBe("follow-up")
})

test("a full queue keeps the overflow draft and permits in-place edits and cancellation", () => {
  const chat = new Chat(1, "codex")
  chat.options = { model: "original", approval: "ask" }
  for (let i = 0; i < 16; i++) {
    chat.input.set("prompt " + i)
    submit(chat, i)
  }
  chat.input.set("overflow")
  chat.options = { model: "later" }
  expect(() => submit(chat, 16)).toThrow("full")
  const first = chat.queue.items[0]!
  chat.queue.beginEdit(chat, first)
  expect(chat.queue.next).toBeUndefined()
  expect(chat.options).toEqual({ model: "original", approval: "ask" })
  chat.input.set("discard this")
  chat.queue.cancelEdit(chat)
  expect(chat.input.text).toBe("overflow")
  expect(chat.options).toEqual({ model: "later" })
  expect(chat.queue.next?.prompt).toBe("prompt 0")
  chat.queue.beginEdit(chat, first)
  chat.input.set("revised")
  submit(chat, 17)
  expect(chat.queue.count).toBe(16)
  expect(chat.queue.next).toMatchObject({ prompt: "revised", order: 0 })
  expect(chat.input.text).toBe("overflow")
})

test("editing queued permissions preserves the draft grant only for the current chat session", () => {
  const sessions = new Conversations()
  const chat = sessions.active
  chat.input.set("later")
  submit(chat, 1)
  const queued = chat.queue.items[0]!
  chat.options = { approval: "full" }
  chat.fullAccessApproved = true
  chat.queue.beginEdit(chat, queued)
  chat.fullAccessApproved = false
  chat.queue.cancelEdit(chat)
  expect(chat.fullAccessApproved).toBe(true)
  chat.queue.beginEdit(chat, queued)
  chat.queue.revokeSavedAccess()
  chat.queue.cancelEdit(chat)
  expect(chat.fullAccessApproved).toBe(false)
  chat.fullAccessApproved = true
  chat.clear()
  expect(chat.fullAccessApproved).toBe(false)
  expect(chat.options.approval).toBeUndefined()
  chat.fullAccessApproved = true
  sessions.switchProvider("codex")
  expect(chat.fullAccessApproved).toBe(false)
})
