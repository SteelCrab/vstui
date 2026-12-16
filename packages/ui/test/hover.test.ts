import { describe, expect, test } from "bun:test"
import { HoverModel, hoverLines, markdownToText } from "../src/hover"
import type { KeyInput } from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

describe("markdownToText", () => {
  test("code blocks stay as they are, marked as code", () => {
    const md = "```rust\nfn  main() {}\n```\n\nRuns **first**."
    expect(markdownToText(md)).toEqual([
      { text: "fn  main() {}", kind: "code" },
      { text: "", kind: "text" },
      { text: "Runs first.", kind: "text" },
    ])
  })

  test("headings, emphasis, inline code, links and escapes become plain text", () => {
    const md = "# Title\n*a* `b_c` [link](http://x) snake_case\\_name __d__"
    expect(markdownToText(md).map((l) => l.text)).toEqual(["Title", "a b_c link snake_case_name d"])
  })

  test("a rule is its own kind, and runs of blank lines become one", () => {
    expect(markdownToText("a\n\n\n---\n\nb")).toEqual([
      { text: "a", kind: "text" },
      { text: "", kind: "text" },
      { text: "", kind: "rule" },
      { text: "", kind: "text" },
      { text: "b", kind: "text" },
    ])
  })

  test("plain text is split into lines only", () => {
    expect(markdownToText("a *b*\nc", false).map((l) => l.text)).toEqual(["a *b*", "c"])
  })
})

describe("hoverLines", () => {
  test("text wraps at spaces; code is cut into pieces of the width", () => {
    const lines = hoverLines([{ text: "one two three", kind: "text" }, { text: "abcdefghij", kind: "code" }, { text: "", kind: "rule" }], 8)
    expect(lines).toEqual([
      { text: "one two", kind: "text" },
      { text: "three", kind: "text" },
      { text: "abcdefgh", kind: "code" },
      { text: "ij", kind: "code" },
      { text: "────────", kind: "rule" },
    ])
  })
})

describe("HoverModel", () => {
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n\n")

  test("shows text at a cell and closes", () => {
    const m = new HoverModel()
    m.show({ text: "x", markdown: false }, { row: 2, col: 4 }, "keyboard")
    expect(m.open).toBe(true)
    expect(m.anchor).toEqual({ row: 2, col: 4 })
    m.close()
    expect(m.open).toBe(false)
  })

  test("an empty hover does not open", () => {
    const m = new HoverModel()
    m.show({ text: "  ", markdown: true }, { row: 0, col: 0 }, "mouse")
    expect(m.open).toBe(false)
  })

  test("a focused hover scrolls with keys and closes with escape", () => {
    const m = new HoverModel()
    m.show({ text: long, markdown: true }, { row: 0, col: 0 }, "keyboard")
    m.focused = true
    m.layout(20, 5)
    expect(m.key(key("down"))).toBe(true)
    expect(m.scroll).toBe(1)
    m.key(key("pagedown"))
    expect(m.scroll).toBe(6)
    m.key(key("end"))
    expect(m.scroll).toBe(m.lines(20).length - 5)
    m.key(key("down"))
    expect(m.scroll).toBe(m.lines(20).length - 5)
    m.key(key("home"))
    expect(m.scroll).toBe(0)
    m.key(key("up"))
    expect(m.scroll).toBe(0)
    expect(m.key(key("escape"))).toBe(true)
    expect(m.open).toBe(false)
  })

  test("an unfocused hover takes no keys", () => {
    const m = new HoverModel()
    m.show({ text: long, markdown: true }, { row: 0, col: 0 }, "keyboard")
    expect(m.key(key("down"))).toBe(false)
  })
})
