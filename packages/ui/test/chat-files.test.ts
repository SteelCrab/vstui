import { expect, test } from "bun:test"
import { mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createTestRenderer } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { ChatFiles } from "../src/chat-files"
import { ChatHistory } from "../src/chat-history"
import { imageMenu } from "../src/chat-images"
import type { MenuHost } from "../src/menu-host"
import { iconSet } from "../src/panels"
import { tempDir } from "./temp"

function fixture() {
  const root = tempDir("vstui-files-")
  mkdirSync(join(root, "src"))
  const add = (name: string, text: string | Buffer) => writeFileSync(join(root, name), text)
  add("src/index.ts", "const sample = 123\n")
  add("my notes.md", "\uFEFF# 문서\n\nLocal notes")
  add("README", "read this")
  const files = new ChatFiles()
  return { files, root, add }
}

function menus() {
  let labels: string[] = []
  let details: string[] = []
  let select: (label: string) => Promise<void> = async () => { throw new Error("No picker") }
  const host: MenuHost = {
    pick: (_, items, accept) => {
      labels = items.map(item => item.label)
      details = items.map(item => item.detail ?? "")
      select = label => {
        const index = labels.indexOf(label)
        expect(index).toBeGreaterThanOrEqual(0)
        return accept(index)
      }
    },
    input: (_, accept) => { select = accept },
  }
  return { host, select: (label: string) => select(label), labels: () => labels, details: () => details }
}

test("text paths attach once and prose, image paths and web URLs stay out of the attachment list", async () => {
  const { root, files } = fixture()
  for (const value of ["", "please review src/index.ts", "https://example.org/notes.md", "foo.png", "my notes", "a.ts\nhello", "file:///bad%00name.md"]) {
    expect(await files.paste(value, root)).toBe(false)
  }
  expect(files.count).toBe(0)
  expect(await files.paste('"my notes.md"\nsrc/index.ts', root)).toBe(true)
  expect(await files.paste(pathToFileURL(join(root, "my notes.md")).href, root)).toBe(true)
  expect(await files.paste("my\\ notes.md", root)).toBe(true)
  expect(files.names).toEqual(["my notes.md", "index.ts"])
  expect(JSON.stringify(files)).toBe("{}")
  const expanded = await files.prompt("Review")
  expect(expanded).not.toContain(root)
  expect(expanded).toContain("Local notes")
  expect(expanded).toContain("const sample = 123")
  expect(expanded.endsWith("Review")).toBe(true)
  files.remove(0)
  expect(await files.prompt("Review")).not.toContain("Local notes")
  files.clear()
  expect(await files.prompt("No files")).toBe("No files")
})

test("invalid, missing, symlink or oversized files cannot partially attach or replace an existing draft", async () => {
  const { files, root, add } = fixture()
  add("binary.bin", Buffer.from([0, 1]))
  add("invalid.txt", Buffer.from([255]))
  add("empty.md", "")
  add("large.ts", "x".repeat(32 * 1024 + 1))
  symlinkSync(join(root, "README"), join(root, "link.md"))
  await files.paste("README", root)
  for (const path of ["large.ts", "binary.bin", "invalid.txt", "empty.md", "link.md"]) {
    await expect(files.paste("src/index.ts\n" + path, root)).rejects.toThrow("UTF-8")
    expect(files.names).toEqual(["README"])
  }
  expect(await files.paste("src/index.ts\nmissing.md", root)).toBe(false)
  expect(files.names).toEqual(["README"])
  add("README", "READ THIS")
  await expect(files.prompt("Review")).rejects.toThrow("README changed")
  unlinkSync(join(root, "README"))
  await expect(files.prompt("Review")).rejects.toThrow("README changed")
  expect(files.names).toEqual(["README"])
})

test("file count and combined bytes are checked across multiple additions", async () => {
  const { files, root, add } = fixture()
  add("first.txt", "x".repeat(32 * 1024))
  add("second.txt", "y".repeat(32 * 1024))
  await files.paste("first.txt\nsecond.txt", root)
  await expect(files.paste("README", root)).rejects.toThrow("64 KB")
  expect(files.count).toBe(2)
  files.clear()
  await files.paste('README\nsrc/index.ts\n"my notes.md"\nfirst.txt', root)
  expect(files.count).toBe(4)
  await expect(files.paste("second.txt", root)).rejects.toThrow("Attach up to 4")
  expect(files.count).toBe(4)
})

test("one picker supports image and file selection, browsing folders, a manual path and removal", async () => {
  const { root } = fixture()
  const chat = new Conversations().active
  const { host, select, labels } = menus()
  const open = () => imageMenu(host, chat.images, root, chat.files)
  open()
  expect(labels()).toContain("Choose Image")
  await select("Choose File")
  await select("src/")
  await select("index.ts")
  open()
  await select("File Path")
  await select("my notes.md")
  expect(chat.attachments).toEqual(["index.ts", "my notes.md"])
  open()
  await select("Remove index.ts")
  expect(chat.attachments).toEqual(["my notes.md"])
})

test("only an explicit send of the same file selection confirms the draft", async () => {
  const { root, files } = fixture()
  const { host, select, labels, details } = menus()
  let sends = 0
  const confirm = () => files.confirm(host, async () => { sends++ })
  await files.paste("src/index.ts", root)
  confirm()
  expect(labels()[0]).toBe("Cancel")
  expect(details().join(" ")).toContain("index.ts")
  await select("Cancel")
  expect(sends).toBe(0)
  confirm()
  await files.paste("README", root)
  await select("Send")
  expect(sends).toBe(0)
  confirm()
  await select("Send")
  expect(sends).toBe(1)
})

test("file-only drafts stay in their chat, prompt on Enter and persist only the displayed filename", async () => {
  const { root } = fixture()
  const sessions = new Conversations()
  const chat = sessions.active
  await chat.files.paste('"my notes.md"', root)
  expect(chat.hasDraft).toBe(true)
  expect(chat.title()).toBe("my notes.md")
  sessions.start("codex")
  expect(sessions.active).not.toBe(chat)
  expect(sessions.active.files.count).toBe(0)
  expect(chat.key({ name: "return", ctrl: false, shift: false, option: false, meta: false, sequence: "" }))
    .toEqual({ kind: "send", prompt: "Review the attached files." })
  const history = new ChatHistory(join(root, "config", "settings.json"), root)
  chat.begin(1, chat.describe("Review"), null, 0)
  history.track(sessions)
  history.flush()
  const dir = join(root, "config", "history")
  const saved = readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")
  expect(saved).toContain("my notes.md")
  expect(saved).not.toContain("Local notes")
  expect(saved).not.toContain(root)
  chat.clear()
  expect(chat.hasDraft).toBe(false)
})

test("the attachment chip shows file counts and the same menu target when files are attached", async () => {
  const { root } = fixture()
  const ui = await createTestRenderer({ width: 100, height: 22 })
  try {
    const sessions = new Conversations()
    const actions: WorkspaceAction[] = []
    await sessions.active.files.paste("README\nsrc/index.ts", root)
    const chat = new ChatWorkspace(ui.renderer, sessions, iconSet("unicode"), action => actions.push(action))
    chat.visible = true
    ui.renderer.root.add(chat)
    await ui.renderOnce()
    const lines = ui.captureCharFrame().split("\n")
    const row = lines.findIndex(line => line.includes("▤ 2 README"))
    expect(row).toBeGreaterThan(0)
    await ui.mockMouse.click(lines[row]!.indexOf("README"), row)
    expect(actions).toEqual(["images"])
  } finally {
    await ui.dispose()
  }
})
