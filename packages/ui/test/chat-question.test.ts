import { expect, test } from "bun:test"
import { Conversations } from "../src/agent-workspace"
import { nextQueuedChat } from "../src/chat-queue"
import { finishQuestion } from "../src/chat-question"
import { projectTabs } from "../src/project-tabs"

const ask = (text: string) => finishQuestion([{ kind: "agent", text }])

test("only a final question and consecutive single-choice labels are actionable", () => {
  expect(ask("Here is the plan.\n\n**어떤 테마로 할까요?**\n1. **밝게**\n2. 어둡게\n")).toEqual({
    question: "어떤 테마로 할까요?", options: ["1. 밝게", "2. 어둡게"],
  })
  expect(ask("Proceed?\n\n(A) /parallel review\n(B) Stop")?.options).toEqual(["A. /parallel review", "B. Stop"])
  for (const text of [
    "Summary\n1. Green\n2. Red", "Choose?\n1. One", "Choose?\n1. First\n3. Third",
    "Choose?\n1. First\nB. Second", "Choose?\n1. First\n2. First", "Choose?\n1. First\n2. Second\nMore text",
    "~~~\nChoose?\n1. First\n2. Second", "~~~\nChoose?\n1. First\n2. Second\n~~~", "Choose?\n- Yes\n- No",
    "Choose?\n1. X\n2. " + "x".repeat(300), "Choose?\n" + Array.from({ length: 9 }, (_, i) => (i + 1) + ". x" + i).join("\n"),
  ]) expect(ask(text)).toBeUndefined()
})

test("the single-choice CLI tool and explicit question block expose visible labels only", () => {
  const detail = JSON.stringify({ question: "Color?", options: ["Green", "Red"] })
  const expected = { question: "Color?", options: ["1. Green", "2. Red"] }
  expect(finishQuestion([{ kind: "tool", name: "AskUserQuestion", detail }])).toEqual(expected)
  const block = { kind: "agent" as const, text: "Review complete.\n\n~~~vstui-question\n" + detail + "\n~~~" }
  expect(finishQuestion([block])).toEqual(expected)
  expect(block.text).toBe("Review complete.\n\nColor?\n1. Green\n2. Red")
  expect(finishQuestion([{ kind: "tool", name: "Other", detail }])).toBeUndefined()
  for (const invalid of ['{"question":"x","options":[1,2]}', "{", '{"question":"x","options":["\\n","two"]}']) {
    expect(finishQuestion([{ kind: "tool", name: "AskUserQuestion", detail: invalid }])).toBeUndefined()
  }
  expect(finishQuestion([{ kind: "agent", text: "Color?\n1. Green\n2. Red", summary: true }])).toBeUndefined()
})

test("only the deciding tab holds queued messages, and an account switch drops stale choices", () => {
  const sessions = new Conversations()
  const first = sessions.active
  first.begin(1, "hello", null, 1)
  first.apply(1, { type: "done", ok: true, stopped: false })
  first.question = ask("Proceed?\n1. Yes\n2. No")
  sessions.start()
  const second = sessions.active
  for (const [order, chat] of [first, second].entries()) chat.queue.submit(chat, {
    prompt: "later", provider: chat.providerId, bufferId: null, images: chat.images.copy(), files: chat.files.copy(), options: {},
  }, order)
  expect(nextQueuedChat(sessions.chats)).toBe(second)
  expect(projectTabs(undefined, "/", sessions).map(chat => !!chat.choosing)).toEqual([false, true])
  first.queue.clear(first)
  sessions.active = first
  sessions.switchProvider("codex")
  expect(first.question).toBeUndefined()
  first.question = ask("Proceed?\n1. Yes\n2. No")
  first.clear()
  expect(first.question).toBeUndefined()
})
