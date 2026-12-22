import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Conversations } from "../src/agent-workspace"
import { ChatWorker, WorkerGroup } from "../src/worker-group"
import { chatContext } from "../src/chat-context"
import { ChatHistory } from "../src/chat-history"
import { isChatTitle } from "../src/chat-title"
import type { KeyInput } from "../src/keymap"
import { tempDir } from "./temp"

const key = (name: string): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false })

function fixture(onError?: (error: Error) => void) {
  const root = tempDir("vstui-chat-history-")
  const settings = join(root, "config", "settings.json")
  const directory = join(root, "config", "history")
  const sessions = new Conversations()
  const history = new ChatHistory(settings, root, onError)
  const file = () => join(directory, readdirSync(directory)[0]!)
  function save() {
    history.track(sessions)
    history.flush()
  }
  function reopen(project = root) {
    const restored = new Conversations()
    new ChatHistory(settings, project).restore(restored)
    return restored
  }
  return { root, settings, sessions, history, directory, file, save, reopen }
}

test("native sessions are per chat and project, with transcript fallback for invalid IDs and old servers", () => {
  const { sessions, save, reopen, file, root } = fixture()
  const id = randomUUID()
  sessions.switchProvider("codex", { id, label: "work" })
  const chat = sessions.active
  chat.entries.push({ kind: "agent", text: "prior answer" })
  const session = { id: "thread-1", provider: "codex", accountId: id, policy: "sandbox-read-only" }
  chat.nativeSession = session
  sessions.start("claude")
  sessions.active.entries.push({ kind: "agent", text: "second answer" })
  sessions.active.nativeSession = { id: "claude-2", provider: "claude", policy: "mode-default" }
  save()
  const restored = reopen()
  expect(restored.active.nativeSession?.id).toBe("claude-2")
  const previous = restored.chats.find(c => c.layoutId === chat.layoutId)!
  const context = chatContext(previous)
  const request = context.request("next", false, true)
  expect(request.prompt).toBe("next")
  expect(request.resume?.session).toEqual(session)
  expect(request.resume?.fallback).toContain("prior answer")
  expect(request.resume?.fallback).not.toContain("second answer")
  expect(context.request("next", false, false).prompt).toBe(request.resume!.fallback + "next")
  context.sent()
  expect(context.request("again", false, true)).toEqual({ prompt: "again" })
  mkdirSync(join(root, "other"))
  expect(reopen(join(root, "other")).active.nativeSession).toBeUndefined()

  const data = JSON.parse(readFileSync(file(), "utf8"))
  const row = data.chats.find((r: { id: string }) => r.id === chat.layoutId)
  for (const invalid of [{ id: "--help" }, { id: "x".repeat(129) }, { accountId: randomUUID() }, { provider: "claude" }]) {
    row.session = { ...session, ...invalid }
    writeFileSync(file(), JSON.stringify(data))
    const chat = reopen().chats.find(c => c.layoutId === row.id)!
    expect(chat.nativeSession).toBeUndefined()
    expect(chatContext(chat).request("next", false, true).prompt).toContain("prior answer")
  }
})

test("switching accounts shares the recent messages but never the previous account's session, also after a reopen", () => {
  const { sessions, save, reopen } = fixture()
  sessions.switchProvider("codex", { id: randomUUID(), label: "work" })
  const chat = sessions.active
  chat.entries.push({ kind: "user", text: "earlier title", context: null }, { kind: "agent", text: "earlier answer" })
  chat.nativeSession = { id: "work-thread", provider: "codex", accountId: chat.accountId, policy: "sandbox-read-only" }
  sessions.switchProvider("codex", { id: randomUUID(), label: "personal" })
  expect(chat.nativeSession).toBeUndefined()
  expect(chatContext(chat).request("new", false, true).prompt).toContain("earlier answer")
  save()
  const switched = reopen().active
  expect(switched.nativeSession).toBeUndefined()
  const request = chatContext(switched).request("new", false, true)
  expect(request.resume).toBeUndefined()
  expect(request.prompt).toContain("earlier title")
  expect(request.prompt).toContain("earlier answer")
  expect(request.prompt.endsWith("\n\nnew")).toBe(true)
})

test("tool screenshots stay in the live chat and are not saved with the transcript", () => {
  const { sessions, save, reopen, file } = fixture()
  const chat = sessions.active
  chat.entries.push({ kind: "image", source: { bytes: Buffer.from("private pixels"), extension: ".png" } })
  chat.entries.push({ kind: "agent", text: '::browser-complete{title="Checked weather"}' })
  save()
  expect(readFileSync(file(), "utf8")).not.toContain("pixels")
  const restored = reopen().active.entries
  expect(restored.some(entry => entry.kind === "image")).toBe(false)
  expect(restored.some(entry => entry.kind === "agent" && entry.text.includes("Checked weather") && !entry.text.includes("::browser"))).toBe(true)
})

test("worker labels reopen under their original prompts without carrying over live sessions or private output", () => {
  const { sessions, save, reopen, file } = fixture()
  const chat = sessions.active
  const first = new WorkerGroup(42)
  first.updateNative("private-id", "Read totals", "running")
  first.jobs[0]!.detail = "private tool"
  first.jobs[0]!.report.text = "private report"
  chat.begin(42, "Inspect", null, 100)
  chat.addGroup(first)
  save()
  expect(reopen().active.latestGroup?.jobs[0]?.state).toBe("unknown")
  first.jobs[0]!.state = "completed"
  chat.running = null
  save()
  expect(reopen().active.latestGroup?.jobs[0]?.state).toBe("completed")
  const second = new WorkerGroup()
  const worker = new ChatWorker(43, "Run tests")
  worker.state = "failed"
  second.jobs.push(worker)
  chat.begin(43, "Check", null, 101)
  chat.addGroup(second)
  save()
  const reopened = reopen()
  expect(reopened.chats).toHaveLength(1)
  expect(reopened.active.entries.map(e => e.kind === "note" ? e.group?.jobs[0]?.title : e.kind))
    .toEqual(["user", "Read totals", "user", "Run tests"])
  expect(reopened.active.latestGroup?.jobs[0]?.state).toBe("failed")
  expect(reopened.active.running).toBeNull()
  const saved = readFileSync(file(), "utf8")
  expect(saved).not.toContain("private")
  const tampered = JSON.parse(saved)
  tampered.chats[0].messages[0].workers[0].state = "running"
  writeFileSync(file(), JSON.stringify(tampered))
  expect(() => reopen()).toThrow("Invalid or unsafe project storage")
})

test("question times survive reopening without assigning dates to older history", () => {
  const { sessions, save, reopen } = fixture()
  const chat = sessions.active
  chat.entries.push({ kind: "user", text: "legacy", context: null })
  const now = Date.now()
  chat.begin(1, "recent", null, now)
  save()
  const questions = reopen().active.entries.filter(entry => entry.kind === "user")
  expect(questions.map(question => question.sentAt)).toEqual([undefined, now])
})

test("a queue edit never replaces a different draft on disk and pending turns never auto-restore", () => {
  const { sessions, save, file, reopen } = fixture()
  const chat = sessions.active
  chat.options = { model: "sonnet", effort: "high" }
  chat.queue.submit(chat, { prompt: "queued text", files: chat.files.copy(), images: chat.images.copy(),
    provider: chat.providerId, bufferId: null, options: { model: "queued-model", approval: "full", confirmed: true } }, 1)
  chat.input.set("unrelated draft")
  chat.queue.beginEdit(chat, chat.queue.items[0]!)
  chat.input.insert("edit")
  save()
  expect(readFileSync(file(), "utf8")).not.toContain("queued")
  const restored = reopen().active
  expect(restored.input.text).toBe("unrelated draft")
  expect(restored.options).toEqual({ model: "sonnet", effort: "high" })
  expect(restored.queue.count).toBe(0)
})

test("a blank chat only writes history when the user departs from the configured provider", () => {
  const { sessions, directory, save, settings, root } = fixture()
  sessions.configure("codex", [])
  save()
  expect(existsSync(directory)).toBe(false)
  sessions.switchProvider("claude")
  save()
  const restored = new Conversations()
  restored.configure("codex", [])
  expect(new ChatHistory(settings, root).restore(restored)).toBe(true)
  expect(restored.active.providerId).toBe("claude")
  expect(restored.active.layoutId).toBe(sessions.active.layoutId)
})

test("reported Claude models follow the active turn and never become saved model preferences", () => {
  const { sessions, save, reopen } = fixture()
  const chat = sessions.active
  chat.options = { model: "opus" }
  const info = { type: "claudeInfo", version: "2.1.354", model: "claude-opus-5-6" } as const
  chat.begin(1, "one", null, 1, "opus")
  chat.apply(1, info)
  expect(chat.modelLabel).toBe("Opus 5.6")
  chat.apply(1, { type: "done", ok: true, stopped: false })
  chat.apply(1, { ...info, model: "claude-haiku-5-5" })
  expect(chat.modelLabel).toBe("Opus 5.6")
  save()
  const restored = reopen().active
  expect(restored.options).toEqual({ model: "opus" })
  expect(restored.claudeVersion).toBeUndefined()
  expect(restored.modelLabel).toBe("Opus")
  chat.begin(2, "queued", null, 2, "sonnet")
  chat.apply(2, { ...info, model: "claude-sonnet-5-6" })
  expect(chat.modelLabel).toBe("Opus")
  chat.apply(2, { type: "done", ok: true, stopped: false })
  sessions.switchProvider("claude", { id: randomUUID(), label: "other" })
  expect(chat.modelLabel).toBeUndefined()
  expect(chat.claudeVersion).toBeUndefined()
})

test("empty agents retain their own model and profile without persisting approvals or profile names", () => {
  const { sessions, history, settings, root, save, reopen, file } = fixture()
  expect(history.restore(sessions)).toBe(false)
  const first = sessions.active
  first.options = { model: "opus", effort: "max", speed: "standard", approval: "full", confirmed: true, worker: true }
  save()
  expect(reopen().active.options).toEqual({ model: "opus", effort: "max", speed: "standard" })
  const previous = statSync(file()).ino
  first.options.approval = "ask"
  save()
  expect(statSync(file()).ino).toBe(previous)
  first.options.speed = "fast"
  save()
  expect(reopen().active.options.speed).toBe("fast")
  const id = randomUUID()
  sessions.addAgent("codex", { id, label: "private account" })
  const second = sessions.active
  save()
  expect(reopen().active.accountId).toBe(id)
  second.options = { model: "gpt-test", effort: "ultra", speed: "fast", approval: "auto" }
  sessions.addAgent("claude")
  sessions.active = second
  save()
  const raw = readFileSync(file(), "utf8")
  expect(raw).not.toMatch(/private account|approval|confirmed|worker|sessionId/)
  const restored = new Conversations()
  expect(new ChatHistory(settings, root).restore(restored)).toBe(true)
  expect(restored.chats.map(chat => chat.layoutId)).toEqual(sessions.chats.map(chat => chat.layoutId))
  expect(restored.active.layoutId).toBe(second.layoutId)
  expect(restored.active.accountId).toBe(id)
  expect(restored.active.accountLabel).toBeUndefined()
  expect(restored.active.options).toEqual({ model: "gpt-test", effort: "ultra", speed: "fast" })
  expect(restored.chats[0]!.options).toEqual({ model: "opus", effort: "max", speed: "fast" })
  expect(restored.chats[2]!.options).toEqual({})
})

test("Antigravity and OpenCode retain their own models and drafts without inheriting a local account", () => {
  const { sessions, save, reopen, file } = fixture()
  sessions.switchProvider("antigravity")
  sessions.active.options = { model: "Gemini 3.1 Pro (High)" }
  sessions.active.input.set("gemini draft")
  sessions.addAgent("opencode")
  sessions.active.options = { model: "provider/org/model#high" }
  sessions.active.input.set("open draft")
  save()
  const restored = reopen()
  expect(restored.chats.map(chat => [chat.provider, chat.options.model, chat.input.text])).toEqual([
    ["Antigravity", "Gemini 3.1 Pro (High)", "gemini draft"],
    ["OpenCode", "provider/org/model#high", "open draft"],
  ])
  const history = JSON.parse(readFileSync(file(), "utf8"))
  history.chats[0].accountId = randomUUID()
  writeFileSync(file(), JSON.stringify(history))
  expect(() => reopen()).toThrow("Invalid or unsafe project storage")
})

test("untrusted model options cannot override permissions or invalidate an otherwise usable draft", () => {
  const { sessions, save, reopen, file } = fixture()
  sessions.active.input.set("retain this")
  save()
  const stored = JSON.parse(readFileSync(file(), "utf8"))
  const options = { approval: "full", confirmed: true, worker: true, speed: "fast", effort: "ultra" }
  const restore = (provider: string, patch: object) => {
    Object.assign(stored.chats[0], { provider, options: { ...options, ...patch } })
    writeFileSync(file(), JSON.stringify(stored))
    const { active } = reopen()
    expect(active.input.text).toBe("retain this")
    return active.options
  }
  expect(restore("codex", { model: "--unsafe" })).toEqual({})
  expect(restore("codex", { model: "a".repeat(129) })).toEqual({})
  expect(restore("codex", { model: "custom:v2", speed: "standard" })).toEqual({ model: "custom:v2", effort: "ultra" })
  expect(restore("claude", { model: "sonnet" })).toEqual({ model: "sonnet" })
  expect(restore("claude", { model: "claude-opus-4-6", effort: "xhigh" })).toEqual({ model: "claude-opus-4-6" })
  expect(restore("custom", { model: "opus" })).toEqual({})
})

test("SSH chat history is private to a host and folder and never inherits a local profile", () => {
  const { sessions, root, settings, history, file, save } = fixture()
  const remote = { host: "one.example", path: root }
  const ssh = new ChatHistory(settings, remote)
  const chats = new Conversations()
  const account = { id: randomUUID(), label: "private profile" }
  chats.start("codex", account)
  chats.active.options = { model: "remote-model", effort: "high", approval: "full" }
  chats.active.input.set("remote draft")
  chats.active.entries.push({ kind: "agent", text: "remote response" })
  ssh.track(chats)
  ssh.flush()
  const path = file()
  const raw = readFileSync(path, "utf8")
  for (const value of [root, remote.host, account.id, account.label, "approval"]) expect(raw).not.toContain(value)
  const tampered = JSON.parse(raw)
  tampered.chats[0].accountId = account.id
  writeFileSync(path, JSON.stringify(tampered))
  expect(history.restore(sessions)).toBe(false)
  sessions.active.input.set("local draft")
  save()
  const restored = new Conversations()
  expect(new ChatHistory(settings, { ...remote, host: "two.example" }).restore(restored)).toBe(false)
  expect(new ChatHistory(settings, { ...remote, path: "/another-remote-folder" }).restore(restored)).toBe(false)
  expect(new ChatHistory(settings, remote).restore(restored)).toBe(true)
  expect(restored.active.input.text).toBe("remote draft")
  expect(restored.active.entries).toEqual([{ kind: "agent", text: "remote response" }])
  expect(restored.active.options).toEqual({ model: "remote-model", effort: "high" })
  expect(restored.active.accountId).toBeUndefined()
})

test("saved sidebar entries include provider and title without drafts or account details", () => {
  const { sessions, save, history } = fixture()
  expect(history.summaries()).toEqual([])
  const first = sessions.active
  first.input.set("unsent request")
  first.accountId = randomUUID()
  sessions.start()
  const second = sessions.active
  second.providerId = "codex"
  second.begin(1, "Review\n this", null, 0)
  second.apply(1, { type: "done", ok: true, stopped: false })
  save()
  expect(history.summaries()).toEqual([
    { layoutId: second.layoutId, providerId: "codex", title: "Review this", active: true },
    { layoutId: first.layoutId, providerId: first.providerId, title: "New Chat", active: false },
  ])
  second.customTitle = "Custom"
  save()
  expect(history.summaries()[0]?.title).toBe("Custom")
})

test("a modified Enter never sends attached files and a multiline draft reopens with its indentation", async () => {
  const { root, sessions, save, reopen } = fixture()
  const chat = sessions.active
  writeFileSync(join(root, "sample.md"), "sample")
  await chat.files.paste("sample.md", root)
  expect(chat.key({ ...key("return"), shift: true })).toBeNull()
  expect(chat.input.text).toBe("\n")
  expect(chat.files.count).toBe(1)
  chat.input.insert("  first\n\n  second")
  const prompt = "\n  first\n\n  second"
  save()
  const restored = reopen().active
  expect(restored.input.text).toBe(prompt)
  expect(restored.input.lineCount).toBe(4)
  expect(restored.key(key("enter"))).toEqual({ kind: "send", prompt })
})

test("existing references become visible, editable Markdown and are never appended twice", () => {
  const { sessions, save, reopen, file, settings, root } = fixture()
  sessions.active.input.set("user request")
  save()
  const stored = JSON.parse(readFileSync(file(), "utf8"))
  stored.chats[0].quote = "첫 줄\n\nlast line"
  writeFileSync(file(), JSON.stringify(stored))
  const restored = reopen()
  const original = "> 첫 줄\n> \n> last line\n\nuser request"
  expect(restored.active.input.text).toBe(original)
  expect(restored.active.describe(original)).toBe(original)
  restored.active.input.insert("!")
  const history = new ChatHistory(settings, root)
  history.track(restored)
  history.flush()
  expect(JSON.parse(readFileSync(file(), "utf8")).chats[0]).not.toHaveProperty("quote")
  expect(reopen().active.input.text).toBe(original + "!")
  restored.active.input.set("replacement")
  expect(restored.active.describe(restored.active.draftPrompt())).toBe("replacement")
})

test("a reference-only draft from older history stays visible in its own chat until edited", () => {
  const { sessions, save, reopen, file } = fixture()
  sessions.active.input.set("temporary")
  save()
  const stored = JSON.parse(readFileSync(file(), "utf8"))
  stored.chats[0].draft = ""
  stored.chats[0].quote = "legacy message"
  writeFileSync(file(), JSON.stringify(stored))
  const restored = reopen()
  expect(restored.active.hasDraft).toBe(true)
  expect(restored.active.input.text).toBe("> legacy message\n\n")
  expect(restored.active.entries).toHaveLength(0)
  restored.start()
  expect(restored.active.input.empty).toBe(true)
})

test("a renamed empty tab is retained, and its name is independent of the first message", () => {
  const { sessions, save, reopen } = fixture()
  const chat = sessions.active
  chat.customTitle = "첫 번째"
  save()
  expect(reopen().active.title()).toBe("첫 번째")
  sessions.start("codex")
  expect(sessions.active).not.toBe(chat)
  sessions.active = chat
  chat.begin(1, "original user prompt", null, 0)
  chat.apply(1, { type: "done", ok: true, stopped: false })
  expect(chat.title()).toBe("첫 번째")
  save()
  chat.customTitle = "second name"
  save()
  const restored = reopen()
  expect(restored.active.title()).toBe("second name")
  expect(restored.active.entries).toEqual([{ kind: "user", text: "original user prompt", context: null }])
  chat.clear()
  expect(chat.customTitle).toBeUndefined()
  expect(chat.hasContent).toBe(false)
})

test("chat names fit one line of up to 256 code points and cannot inject terminal controls", () => {
  expect(isChatTitle("🌱".repeat(256))).toBe(true)
  for (const bad of [null, 3, "", " ", "  abc", "abc ", "a\nline", "ab\u001b[2J", "a\u0085b", "a\u2028b", "x".repeat(257)]) {
    expect(isChatTitle(bad)).toBe(false)
  }
  const { sessions, save, reopen, file } = fixture()
  sessions.active.customTitle = "valid"
  save()
  const raw = JSON.parse(readFileSync(file(), "utf8"))
  raw.chats[0].title = "bad\nname"
  writeFileSync(file(), JSON.stringify(raw))
  expect(() => reopen()).toThrow()
})

test("only prompts, replies, drafts and provider identities survive reopening, including removed accounts", () => {
  const { root, settings, sessions, history, directory, file, save, reopen } = fixture()
  history.restore(sessions)
  const id = randomUUID()
  sessions.start("codex", { id, label: "private profile name" })
  const chat = sessions.active
  chat.begin(1, "문서 수정", "private context", 0)
  chat.apply(1, { type: "text", text: "First reply" })
  chat.apply(1, { type: "tool", name: "private tool", detail: "private arguments" })
  chat.apply(1, { type: "error", message: "private error" })
  chat.apply(1, { type: "text", text: "한글 두 번째 답변" })
  chat.apply(1, { type: "done", ok: false, stopped: true })
  chat.input.set("draft 🌱")
  sessions.start("custom", undefined, true)
  sessions.active.input.insert("unsubmitted")
  sessions.start("claude", undefined, true)
  sessions.active.terminal = { id: 12345 }
  sessions.active.input.set("private terminal")
  sessions.active = chat
  save()
  const raw = readFileSync(file(), "utf8")
  expect(raw).not.toContain(root)
  expect(raw).not.toContain("private")
  expect(raw).not.toContain("terminal")
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  expect(statSync(file()).mode & 0o777).toBe(0o600)
  const restored = reopen()
  expect(restored.chats).toHaveLength(2)
  expect(restored.chats[0]!.providerId).toBe("custom")
  expect(restored.chats[0]!.input.text).toBe("unsubmitted")
  expect(restored.active.layoutId).toBe(chat.layoutId)
  expect(restored.active.providerId).toBe("codex")
  expect(restored.active.accountId).toBe(id)
  expect(restored.active.running).toBeNull()
  expect(restored.active.input.text).toBe("draft 🌱")
  expect(restored.active.entries).toEqual([
    { kind: "user", text: "문서 수정", context: null },
    { kind: "agent", text: "First reply" },
    { kind: "agent", text: "한글 두 번째 답변" },
  ])
  const tabs = restored.chats.map(c => ({ id: c.layoutId, provider: c.providerId }))
  restored.restore(tabs, chat.layoutId, () => ({ id: randomUUID(), label: "different login" }))
  expect(restored.active.accountId).toBe(id)
  const other = join(root, "other")
  mkdirSync(other)
  expect(reopen(other).active.entries).toEqual([])
  symlinkSync(root, join(root, "alias"))
  expect(reopen(join(root, "alias")).active.accountId).toBe(id)
  expect(() => new ChatHistory("relative", root)).toThrow()
  expect(() => new ChatHistory(settings, "relative")).toThrow()
})

test("unchanged syncs, cursor moves and tool events cause no rewrite, while streaming and draft edits do", () => {
  const { sessions, history, directory, file, save, reopen } = fixture()
  const chat = sessions.active
  save()
  expect(existsSync(directory)).toBe(false)
  chat.begin(1, "Hello", null, 0)
  chat.apply(1, { type: "text", text: "one" })
  chat.input.set("ABC")
  history.track(sessions)
  expect(existsSync(directory)).toBe(false)
  history.flush()
  const previous = statSync(file()).ino
  chat.input.key(key("left"))
  chat.input.set("ABC")
  for (let i = 0; i < 50; i++) save()
  expect(statSync(file()).ino).toBe(previous)
  chat.apply(1, { type: "text", text: " two" })
  save()
  expect(reopen().active.entries.at(-1)).toEqual({ kind: "agent", text: "one two" })
  const next = statSync(file()).ino
  chat.apply(1, { type: "tool", name: "read", detail: "ignored" })
  save()
  expect(statSync(file()).ino).toBe(next)
  chat.input.selectFrom(1)
  chat.input.insert("BC")
  chat.input.key(key("home"))
  chat.input.key(key("delete"))
  chat.input.key(key("end"))
  chat.input.key(key("backspace"))
  save()
  expect(reopen().active.input.text).toBe("B")
  chat.clear()
  chat.input.set("")
  save()
  expect(reopen().active.input.empty).toBe(true)
  expect(reopen().active.entries).toEqual([])
})

test("the latest 32 tabs retain order and explicitly closed conversations do not return", () => {
  const { sessions, save, reopen } = fixture()
  for (let i = 0; i < 35; i++) {
    sessions.start()
    sessions.active.begin(i, "Question " + i, null, 0)
    sessions.active.apply(i, { type: "done", stopped: false, ok: true })
  }
  save()
  const open = reopen().chats
  expect(open).toHaveLength(32)
  expect(open.at(-1)!.title()).toBe("Question 3")
  sessions.close(sessions.active)
  save()
  expect(reopen().chats.map(chat => chat.title())).toEqual(open.slice(1).map(chat => chat.title()))
})

test("oversized messages retain a title and readable recent text, while oversized drafts preserve the last good file", () => {
  const { sessions, file, save, reopen } = fixture()
  sessions.active.begin(1, "Title", null, 0)
  sessions.active.apply(1, { type: "text", text: "답🌱".repeat(200_000) })
  sessions.active.input.set("keep this")
  save()
  expect(statSync(file()).size).toBeLessThanOrEqual(1024 * 1024)
  const restored = reopen().active
  expect(restored.input.text).toBe("keep this")
  expect(restored.title()).toBe("Title")
  const answer = restored.entries[1]
  if (answer?.kind !== "agent") throw new Error("Missing truncated reply")
  expect(answer.text).toStartWith("답🌱")
  expect(answer.text).toEndWith("…")
  expect(answer.text.isWellFormed()).toBe(true)
  const original = readFileSync(file(), "utf8")
  sessions.active.input.set("대".repeat(400_000))
  expect(save).toThrow()
  expect(readFileSync(file(), "utf8")).toBe(original)
})

test("corruption, provider mismatches and unsafe storage never replace a good conversation or disclose JSON contents", () => {
  const { sessions, directory, file, save, reopen } = fixture()
  sessions.active.input.set("draft")
  save()
  const path = file()
  const original = readFileSync(path, "utf8")
  const stored = JSON.parse(original)
  const row = stored.chats[0]
  for (const source of [
    "{private secret", JSON.stringify({ ...stored, version: 2 }), JSON.stringify({ ...stored, active: randomUUID() }),
    JSON.stringify({ ...stored, chats: [row, row] }), JSON.stringify({ ...stored, chats: [{ ...row, accountId: "../unknown" }] }),
    JSON.stringify({ ...stored, chats: [{ ...row, quote: "\x1b[2J" }] }),
    JSON.stringify({ ...stored, chats: [{ ...row, quote: ["invalid"] }] }),
    JSON.stringify({ ...stored, chats: [{ ...row, messages: [{ kind: "tool", text: "private secret" }] }] }),
  ]) {
    writeFileSync(path, source)
    expect(reopen).toThrow("Invalid or unsafe project storage")
    sessions.active.input.insert("!")
    expect(save).toThrow()
    expect(readFileSync(path, "utf8")).toBe(source)
  }
  writeFileSync(path, original)
  chmodSync(directory, 0o755)
  expect(save).toThrow()
  chmodSync(directory, 0o700)
  chmodSync(path, 0o644)
  expect(save).toThrow()
  chmodSync(path, 0o600)
  linkSync(path, path + ".alias")
  expect(save).toThrow()
  expect(readFileSync(path, "utf8")).toBe(original)
})

test("the debounce writes the latest draft and reports an unsafe replacement once", async () => {
  const errors: Error[] = []
  const { sessions, history, file, reopen } = fixture(error => errors.push(error))
  for (const word of ["early", "latest"]) {
    sessions.active.input.set(word)
    history.track(sessions)
  }
  await Bun.sleep(500)
  expect(reopen().active.input.text).toBe("latest")
  writeFileSync(file(), "{sensitive failure")
  sessions.active.input.insert("!")
  history.track(sessions)
  await Bun.sleep(500)
  expect(errors).toHaveLength(1)
  expect(errors[0]!.message).not.toContain("sensitive failure")
  expect(readFileSync(file(), "utf8")).toBe("{sensitive failure")
})
