import { Renderable, TextAttributes, type OptimizedBuffer } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { expect, test } from "bun:test"
import { AgentsModel } from "../src/agents-view"
import { paintChatMarkdown } from "../src/chat-markdown"
import { color, currentTheme, theme } from "../src/theme"

const workspace = { workspace: true, showAgentName: false, showContext: false }
const reply = (message: string) => {
  const chat = new AgentsModel()
  chat.entries.push({ kind: "agent", text: message })
  return chat
}

test("only assistant workspace replies render Markdown, retaining the exact source entry for copying", () => {
  const message = [
    "## Results",
    "**Done** and _ready_. See [guide](https://example.invalid/guide).",
    "- First",
    "- Second",
    "",
    "> Note",
    "",
    "~~~ts",
    "const name = '**literal**'",
    "~~~",
    "",
    "| Task | Result |",
    "| --- | --- |",
    "| Build | Passed |",
  ].join("\n")
  const chat = new AgentsModel()
  chat.begin(1, "**prompt**", null, 0)
  chat.apply(1, { type: "text", text: message })
  chat.apply(1, { type: "done", ok: true, stopped: false })
  const lines = chat.lines(60, 0, true, workspace)
  expect(lines[0]?.text).toBe("**prompt**")
  expect(lines[0]?.markdown).toBeUndefined()
  const rendered = lines.filter(line => line.entry?.kind === "agent")
  const result = rendered.map(line => line.text).join("\n")
  expect(result).toContain("Results")
  expect(result).toContain("Done and ready. See guide.")
  expect(result).toContain("• First\n• Second")
  expect(result).toContain("▎ Note")
  expect(result).toContain("const name = '**literal**'")
  expect(result).toContain("│ Build │ Passed │")
  expect(rendered.every(row => row.entry === chat.entries[1] && row.markdown)).toBe(true)
  expect(chat.entries[1]).toEqual({ kind: "agent", text: message })
  expect(chat.lines(60, 0).some(line => line.text === "## Results")).toBe(true)
})

test("blank lines and indentation of plain replies survive, and explicit newlines stop continuation after a word wrap", () => {
  const source = "one two three\nnext\n\n  test"
  const chat = new AgentsModel()
  chat.begin(1, source, null, 0)
  chat.apply(1, { type: "text", text: source })
  const rows = chat.lines(7, 0, false, workspace)
  for (const entry of chat.entries) {
    const lines = rows.filter(line => line.entry === entry)
    expect(lines.map(line => line.text)).toEqual(["one two", "three", "next", "", "  test"])
    expect(lines.map(line => line.continued)).toEqual([false, true, false, false, false])
    expect(lines.every(line => line.markdown === undefined)).toBe(true)
  }
})

test("soft wraps are distinct from explicit Markdown breaks and code lines", () => {
  const chat = reply("**one two three**\nnext\n\nfresh\n\n~~~\nabcdefg\nA\n~~~")
  const rows = chat.lines(7, 0, true, workspace)
  expect(rows.map(line => [line.text, line.continued])).toEqual([
    ["one two", false], ["three", true], ["next", false], ["", false], ["fresh", false], ["", false],
    [" abcde", false], [" fg", true], [" A", false],
  ])
})

test("streaming reparses only the growing entry, preserving older layouts until resize", () => {
  const chat = reply("# Earlier reply")
  chat.begin(2, "continue", null, 1)
  chat.apply(2, { type: "text", text: "here is **str" })
  const previous = chat.visible(40, 20, 1, true, workspace)
  const before = chat.wraps
  expect(chat.transcript()[0]).toBe(previous[0])
  expect(chat.wraps).toBe(before)
  chat.apply(2, { type: "text", text: "ong**" })
  const next = chat.visible(40, 20, 2, true, workspace)
  expect(next[0]).toBe(previous[0])
  expect(next.find(line => line.text === "here is strong")?.markdown?.segments.at(-1)?.attrs).toBe(TextAttributes.BOLD)
  expect(chat.wraps).toBe(before + 1)
  const resized = chat.lines(8, 3, true, workspace)
  expect(resized[0]).not.toBe(previous[0])
  expect(resized.every(line => !line.entry || Bun.stringWidth(line.text) <= 8)).toBe(true)
})

test("Markdown paint honors the chat palette, emphasis, links and the width of a split pane", async () => {
  const rows = reply("### Title\n**bold** and _italics_\n[guide](https://example.invalid) `code`\n\n> quote\n\n~~~\nlet x = 2\n~~~")
    .lines(48, 0, false, workspace)
  const screen = await createTestRenderer({ width: 40, height: rows.length + 1 })
  try {
    const palette = currentTheme().workspace
    class View extends Renderable {
      protected override renderSelf(buf: OptimizedBuffer) {
        rows.forEach((row, y) => {
          if (row.markdown) paintChatMarkdown(buf, 2, y, 21, row.markdown, color(theme.fg), color(theme.bg))
        })
      }
    }
    screen.renderer.root.add(new View(screen.renderer, { width: 40, height: rows.length }))
    await screen.renderOnce()
    const spans = screen.captureSpans().lines.flatMap(line => line.spans)
    const span = (text: string) => spans.find(s => s.text.includes(text))!
    expect(span("Title").attributes & TextAttributes.BOLD).toBeTruthy()
    expect(span("bold").attributes & TextAttributes.BOLD).toBeTruthy()
    expect(span("italics").attributes & TextAttributes.ITALIC).toBeTruthy()
    expect(span("guide").attributes & TextAttributes.UNDERLINE).toBeTruthy()
    expect(span("code").bg.equals(color(palette["composer.background"] ?? theme.textCodeBlockBg))).toBe(true)
    expect(span("let x").bg.equals(span("code").bg)).toBe(true)
    expect(span("quote").bg.equals(color(palette["sidebar.background"] ?? theme.textBlockQuoteBg))).toBe(true)
    expect(screen.captureCharFrame().split("\n").every(line => !line.slice(23).trim())).toBe(true)
  } finally {
    await screen.dispose()
  }
})
