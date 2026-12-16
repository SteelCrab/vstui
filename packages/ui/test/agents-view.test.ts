import { afterEach, describe, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { KeyInput } from "../src/keymap"
import { AgentsModel, AgentsView, providerName, wrapText } from "../src/agents-view"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

/** The transcript as text, one string per line. */
function shown(m: AgentsModel, width = 30, now = 0): string[] {
  return m.lines(width, now).map((l) => l.text)
}

describe("wrapText", () => {
  test("keeps short lines, blank lines and indentation", () => {
    expect(wrapText("one\n\n  two", 10)).toEqual(["one", "", "  two"])
  })

  test("breaks long lines at spaces and cuts long words", () => {
    expect(wrapText("one two three four", 9)).toEqual(["one two", "three", "four"])
    expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"])
  })

  test("drops a trailing line break and turns tabs into spaces", () => {
    expect(wrapText("a\tb\n", 10)).toEqual(["a    b"])
  })
})

describe("AgentsModel transcript", () => {
  test("an empty chat shows a hint with the provider and the keys", () => {
    const m = new AgentsModel()
    m.provider = "Claude Code"
    const text = shown(m, 40).join("\n")
    expect(text).toContain("Claude Code")
    expect(text).toContain("Enter sends")
    expect(m.lines(40, 0).every((l) => l.style === "hint")).toBe(true)
  })

  test("a turn shows the message, its context, streamed text, tools and a working line", () => {
    const m = new AgentsModel()
    m.begin(1, "fix the bug", "src/main.rs:12", 1000)
    m.apply(1, { type: "text", text: "Look" }, 1000)
    m.apply(1, { type: "text", text: "ing." }, 1000)
    m.apply(1, { type: "tool", name: "Edit", detail: "src/main.rs" }, 1000)
    m.apply(1, { type: "text", text: "Fixed." }, 1000)
    expect(m.lines(30, 4500)).toEqual([
      { text: "› fix the bug", style: "user" },
      { text: "  ↳ src/main.rs:12", style: "context" },
      { text: "", style: "agent" },
      { text: "Looking.", style: "agent" },
      { text: "• Edit src/main.rs", style: "tool" },
      { text: "Fixed.", style: "agent" },
      { text: "Working… 3s", style: "working" },
    ])
    m.apply(1, { type: "done", ok: true, stopped: false }, 5000)
    expect(m.running).toBeNull()
    expect(shown(m, 30, 6000).at(-1)).toBe("Fixed.")
  })

  test("errors and a stop are shown; a second message is set apart", () => {
    const m = new AgentsModel()
    m.begin(1, "one", null, 0)
    m.apply(1, { type: "error", message: "claude was not found." }, 0)
    m.apply(1, { type: "done", ok: false, stopped: false }, 0)
    m.begin(2, "two", null, 0)
    m.apply(2, { type: "done", ok: false, stopped: true }, 0)
    expect(m.lines(30, 0)).toEqual([
      { text: "› one", style: "user" },
      { text: "", style: "agent" },
      { text: "claude was not found.", style: "error" },
      { text: "", style: "agent" },
      { text: "› two", style: "user" },
      { text: "", style: "agent" },
      { text: "Stopped.", style: "note" },
    ])
  })

  test("long messages wrap to the width, the person's under the marker", () => {
    const m = new AgentsModel()
    m.begin(1, "please make the tests pass", null, 0)
    m.apply(1, { type: "tool", name: "Bash", detail: "cargo test --workspace --all-targets" }, 0)
    m.apply(1, { type: "done", ok: true, stopped: false }, 0)
    expect(shown(m, 14)).toEqual(["› please make", "  the tests", "  pass", "", "• Bash cargo …"])
  })

  test("events of another turn are ignored", () => {
    const m = new AgentsModel()
    m.begin(2, "hi", null, 0)
    m.apply(1, { type: "text", text: "old" }, 0)
    m.apply(1, { type: "done", ok: true, stopped: false }, 0)
    expect(m.running?.turn).toBe(2)
    expect(shown(m).join("\n")).not.toContain("old")
  })

  test("terminal escapes and control chars in output are dropped", () => {
    const m = new AgentsModel()
    m.begin(1, "hi", null, 0)
    m.apply(1, { type: "text", text: "\u001b[31mred\u001b[0m\r\n\u0007ok" }, 0)
    expect(shown(m, 30, 0).slice(2, 4)).toEqual(["red", "ok"])
  })

  test("clear empties the chat", () => {
    const m = new AgentsModel()
    m.begin(1, "hi", null, 0)
    m.clear()
    expect(m.entries).toEqual([])
    expect(m.running).toBeNull()
  })
})

describe("AgentsModel scrolling", () => {
  /** A chat with lines `0` to `n - 1` of agent text. */
  function long(n: number): AgentsModel {
    const m = new AgentsModel()
    m.begin(1, "go", null, 0)
    m.apply(1, { type: "text", text: Array.from({ length: n }, (_, i) => String(i)).join("\n") }, 0)
    m.apply(1, { type: "done", ok: true, stopped: false }, 0)
    return m
  }

  test("the view sticks to the bottom as text arrives", () => {
    const m = long(20)
    expect(m.visible(10, 5, 0).map((l) => l.text)).toEqual(["15", "16", "17", "18", "19"])
    m.begin(2, "more", null, 0)
    m.apply(2, { type: "text", text: "new" }, 0)
    expect(m.visible(10, 5, 0).at(-2)?.text).toBe("new")
  })

  test("scrolling up stops following; scrolling back to the bottom follows again", () => {
    const m = long(20)
    m.begin(2, "more", null, 0)
    m.visible(10, 5, 0)
    m.scroll(-6)
    expect(m.visible(10, 5, 0).map((l) => l.text)).toEqual(["13", "14", "15", "16", "17"])
    m.apply(2, { type: "text", text: "new" }, 0)
    expect(m.visible(10, 5, 0)[0]?.text).toBe("13")
    m.scroll(100)
    expect(m.visible(10, 5, 0).at(-1)?.text).toBe("Working… 0s")
    m.apply(2, { type: "text", text: "\nnext" }, 0)
    expect(m.visible(10, 5, 0).at(-2)?.text).toBe("next")
  })

  test("a new prompt shows the bottom again", () => {
    const m = long(20)
    m.visible(10, 5, 0)
    m.scroll(-10)
    m.begin(2, "more", null, 0)
    expect(m.visible(10, 5, 0).at(-1)?.text).toBe("Working… 0s")
  })

  test("page keys scroll by the shown height; the top is the limit", () => {
    const m = long(20)
    m.visible(10, 5, 0)
    m.key(key("pageup"))
    expect(m.visible(10, 5, 0)[0]?.text).toBe("11")
    for (let i = 0; i < 10; i++) m.key(key("pageup"))
    expect(m.visible(10, 5, 0)[0]?.text).toBe("› go")
    m.key(key("pagedown"))
    expect(m.visible(10, 5, 0)[0]?.text).toBe("2")
  })
})

describe("AgentsModel keys", () => {
  test("enter sends the trimmed text; an empty input sends nothing", () => {
    const m = new AgentsModel()
    expect(m.key(key("return"))).toBeNull()
    m.input.set("  fix it ")
    expect(m.key(key("return"))).toEqual({ kind: "send", prompt: "fix it" })
  })

  test("escape stops a running turn, else leaves the input", () => {
    const m = new AgentsModel()
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
    m.begin(1, "hi", null, 0)
    expect(m.key(key("escape"))).toEqual({ kind: "stop" })
  })

  test("other keys edit the input", () => {
    const m = new AgentsModel()
    m.key(key("h"))
    m.key(key("i"))
    m.key(key("backspace"))
    expect(m.input.text).toBe("h")
  })
})

test("providerName names the agent the hint talks about", () => {
  expect(providerName("claude", [])).toBe("Claude Code")
  expect(providerName("codex", [])).toBe("Codex")
  expect(providerName("custom", ["/usr/local/bin/my-agent", "--fast"])).toBe("my-agent")
  expect(providerName("custom", [])).toBe("a custom command")
})

describe("AgentsView", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    await t?.dispose()
    t = null
  })

  async function view(m: AgentsModel, height = 12): Promise<{ t: TestRendererSetup; v: AgentsView; focused: number[] }> {
    t = await createTestRenderer({ width: 40, height })
    const focused: number[] = []
    const v = new AgentsView(t.renderer, m, { focus: () => focused.push(1) })
    v.width = 30
    v.visible = true
    v.hasFocus = true
    t.renderer.root.add(v)
    await t.renderOnce()
    return { t, v, focused }
  }

  test("draws the title, the transcript and the input at the bottom", async () => {
    const m = new AgentsModel()
    m.begin(1, "hello", null, Date.now())
    m.apply(1, { type: "text", text: "Hi there." }, 0)
    m.input.set("next question")
    const { t } = await view(m)
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]).toContain("AGENTS")
    expect(rows[1]).toContain("› hello")
    expect(rows[3]).toContain("Hi there.")
    expect(rows[4]).toContain("Working… 0s")
    expect(rows[11]).toContain("next question")
  })

  test("the input shows a placeholder naming the provider", async () => {
    const m = new AgentsModel()
    m.provider = "Codex"
    const { t } = await view(m)
    expect(t.captureCharFrame().split("\n")[11]).toContain("Ask Codex")
  })

  test("the wheel scrolls the transcript and a click focuses the input", async () => {
    const m = new AgentsModel()
    m.begin(1, "go", null, 0)
    m.apply(1, { type: "text", text: Array.from({ length: 30 }, (_, i) => `row ${i}`).join("\n") }, 0)
    m.apply(1, { type: "done", ok: true, stopped: false }, 0)
    const { t, focused } = await view(m)
    expect(t.captureCharFrame()).toContain("row 29")
    await t.mockMouse.scroll(5, 5, "up")
    await t.renderOnce()
    expect(t.captureCharFrame()).not.toContain("row 29")
    await t.mockMouse.click(5, 11)
    expect(focused.length).toBe(1)
  })
})
