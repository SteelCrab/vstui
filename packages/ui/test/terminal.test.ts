import { afterEach, describe, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { TerminalModes, TerminalRun, TerminalScreenParams } from "@vstui/protocol"
import { PanelView, type PanelContent } from "../src/panel"
import { bindTerminalSelection, paletteColor, runColors, TerminalContent, TerminalModel, TerminalScreen } from "../src/terminal"
import { ANSI_FIELDS, findTheme, loadTheme } from "../src/color-theme"
import { applyTheme, color, currentTheme, theme } from "../src/theme"

const BOLD = 1
const UNDERLINE = 8
const MODES: TerminalModes = { applicationCursor: false, bracketedPaste: false, mouse: false, mouseSgr: false, alternateScreen: false }

function screen(id: number, rows: string[], cursor = { row: 0, col: 0, visible: true }, cols = 20): TerminalScreenParams {
  return { id, cols, rows: rows.length, lines: rows.map((text, row) => ({ row, runs: text ? [{ text }] : [] })), cursor, modes: MODES }
}

describe("colors", () => {
  test("the 16 colors come from the theme, the rest from xterm's palette", () => {
    expect(paletteColor(1)).toBe(theme[ANSI_FIELDS[1]!])
    expect(paletteColor(9)).toBe(theme[ANSI_FIELDS[9]!])
    expect(paletteColor(16)).toBe("#000000")
    expect(paletteColor(196)).toBe("#ff0000")
    expect(paletteColor(110)).toBe("#87afd7")
    expect(paletteColor(231)).toBe("#ffffff")
    expect(paletteColor(232)).toBe("#080808")
    expect(paletteColor(255)).toBe("#eeeeee")
  })

  const run = (r: Partial<TerminalRun>): TerminalRun => ({ text: "x", ...r })

  test("defaults are the terminal's colors", () => {
    expect(runColors(run({}))).toEqual({ fg: theme.terminalFg, bg: theme.terminalBg, attributes: 0 })
  })

  test("bold text of the first 8 colors is bright, as VS Code draws it", () => {
    expect(runColors(run({ fg: 1, style: BOLD }))).toEqual({ fg: theme[ANSI_FIELDS[9]!], bg: theme.terminalBg, attributes: BOLD })
    expect(runColors(run({ fg: 100, style: BOLD })).fg).toBe(paletteColor(100))
  })

  test("the colors follow the color theme", () => {
    const before = currentTheme()
    try {
      applyTheme(loadTheme(findTheme("Light Modern", [])!))
      expect(paletteColor(2)).toBe(theme.ansiGreen)
      expect(theme.ansiGreen.toLowerCase()).toBe("#107c10")
      expect(runColors(run({}))).toEqual({ fg: theme.terminalFg, bg: theme.terminalBg, attributes: 0 })
      expect(theme.terminalBg.toLowerCase()).not.toBe("#181818")
    } finally {
      applyTheme(before)
    }
  })

  test("24-bit colors and attributes", () => {
    const c = runColors(run({ fg: 0x1000000 | 0x123456, bg: 0x1000000 | 0xabcdef, style: UNDERLINE | 4 }))
    expect(c).toEqual({ fg: "#123456", bg: "#abcdef", attributes: UNDERLINE | 4 })
  })

  test("inverse swaps the colors", () => {
    expect(runColors(run({ style: 16 }))).toEqual({ fg: theme.terminalBg, bg: theme.terminalFg, attributes: 0 })
    expect(runColors(run({ fg: 2, bg: 0x1000000 | 0x010203, style: 16 }))).toEqual({ fg: "#010203", bg: theme[ANSI_FIELDS[2]!], attributes: 0 })
  })
})

describe("TerminalScreen", () => {
  test("a screen keeps the rows a later update leaves out", () => {
    const s = new TerminalScreen()
    s.apply(screen(1, ["a", "b", "c"]))
    s.apply({ ...screen(1, ["x"]), rows: 3, lines: [{ row: 1, runs: [{ text: "B" }] }] })
    expect([0, 1, 2].map((r) => s.rowText(r))).toEqual(["a", "B", "c"])
    s.apply({ ...screen(1, ["only"]), rows: 1 })
    expect(s.lines.length).toBe(1)
  })

  test("a prompt change leaves selected output alone, replacing a selected row or resizing clears it", () => {
    const s = new TerminalScreen()
    const frame = screen(1, ["output", "$ "])
    s.apply(frame)
    const range = { start: { row: 0, col: 0 }, end: { row: 0, col: 5 } }
    s.selection = range
    s.apply({ ...frame, lines: [{ row: 1, runs: [{ text: "$ changed" }] }] })
    expect(s.selected(0)?.value).toBe("output")
    s.apply({ ...frame, lines: [{ row: 0, runs: [{ text: "other" }] }] })
    expect(s.takeSelection()).toBeUndefined()
    s.selection = range
    s.apply({ ...frame, cols: 25, lines: [] })
    expect(s.takeSelection()).toBeUndefined()
  })
})

describe("TerminalModel", () => {
  test("new terminals become active; labels are numbered; next wraps", () => {
    const m = new TerminalModel()
    m.add(1, "zsh", false)
    m.add(2, "bash", false)
    expect(m.current()?.id).toBe(2)
    expect(m.labels()).toEqual(["1: zsh", "2: bash"])
    m.next(1)
    expect(m.current()?.id).toBe(1)
    m.next(-1)
    expect(m.current()?.id).toBe(2)
  })

  test("removing the active terminal activates its neighbour", () => {
    const m = new TerminalModel()
    for (const id of [1, 2, 3]) m.add(id, "sh", false)
    m.active = 1
    m.remove(2)
    expect(m.current()?.id).toBe(3)
    m.remove(3)
    expect(m.current()?.id).toBe(1)
    m.remove(1)
    expect(m.current()).toBeUndefined()
  })

  test("the workspace group shares live shell entries but never selects split or task sessions", () => {
    const all = new TerminalModel()
    const group = new TerminalModel()
    const first = all.add(10, "sh", false)
    group.attach(first)
    all.add(11, "task", true)
    const second = all.add(12, "sh", false)
    group.attach(second)
    const split = all.add(13, "sh", false)
    group.select(10)
    first.name = "server"
    first.screen.apply(screen(10, ["running"]))
    expect(group.current()?.screen.rowText(0)).toBe("running")
    expect(group.actions()).toEqual([
      { id: "10", label: "1: server", active: true }, { id: "12", label: "2: sh", active: false },
    ])
    group.next(-1)
    expect(group.current()).toBe(second)
    expect(all.current()).toBe(split)
    group.remove(12)
    expect(group.current()).toBe(first)
    expect(all.find(12)).toBe(second)
  })
})

describe("the terminal in the panel", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    await t?.dispose()
    t = null
  })

  async function panel(model: TerminalModel, focused: boolean, extra: PanelContent[] = []) {
    t = await createTestRenderer({ width: 40, height: 8 })
    const events = { resized: [] as [number, number][], selected: [] as string[], actions: [] as string[] }
    const content = new TerminalContent(model, { resize: (cols, rows) => events.resized.push([cols, rows]) })
    const view = new PanelView(t.renderer, {
      click: () => {},
      select: (id) => events.selected.push(id),
      close: () => {},
      scroll: () => {},
      action: (id) => events.actions.push(id),
    })
    view.tabs = [...extra, content]
    view.activeId = "terminal"
    bindTerminalSelection(view, () => view.active() === content ? model.current()?.screen : undefined, 1)
    view.visible = true
    view.hasFocus = focused
    view.height = 8
    t.renderer.root.add(view)
    await t.renderOnce()
    await Bun.sleep(0)
    return { t, events, view }
  }

  function withScreen(rows: string[], cursor = { row: 1, col: 2, visible: true }): TerminalModel {
    const m = new TerminalModel()
    m.add(1, "sh", false).screen.apply(screen(1, rows, cursor, 40))
    return m
  }

  test("draws the rows under the title and reports its size", async () => {
    const { t, events } = await panel(withScreen(["$ echo hi", "hi", "$"]), true)
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]).toContain("TERMINAL")
    expect(rows[1]!.startsWith("$ echo hi")).toBe(true)
    expect(rows[2]!.startsWith("hi")).toBe(true)
    expect(events.resized).toEqual([[40, 7]])
  })

  test("a backward drag across styled text copies whole graphemes, indentation and blank lines", async () => {
    const model = withScreen(["", "", "  end!"])
    const s = model.current()!.screen
    s.lines[0] = [{ text: "a한", fg: 1 }, { text: "글 e\u0301", style: BOLD }]
    const { t } = await panel(model, true)
    await t.mockMouse.drag(4, 3, 2, 1)
    await t.renderOnce()
    const selected = t.captureSpans().lines[1]!.spans.filter(span => span.bg.equals(color(theme.selection)))
    expect(selected.map(span => span.text).join("")).toBe("한글 e\u0301")
    expect(s.takeSelection()).toBe("한글 e\u0301\n\n  end")
    expect(s.takeSelection()).toBeUndefined()
  })

  test("panel tabs and single clicks never start a text selection", async () => {
    const model = withScreen(["hello", "there"])
    const s = model.current()!.screen
    const { t } = await panel(model, true)
    await t.mockMouse.drag(1, 0, 3, 2)
    expect(s.takeSelection()).toBeUndefined()
    await t.mockMouse.drag(1, 1, 3, 1)
    expect(s.selected(0)?.value).toBe("ell")
    await t.mockMouse.click(2, 1)
    expect(s.takeSelection()).toBeUndefined()
  })

  test("draws runs in their colors", async () => {
    const m = new TerminalModel()
    m.add(1, "sh", false).screen.apply({ ...screen(1, [""], undefined, 40), lines: [{ row: 0, runs: [{ text: "red", fg: 1 }, { text: " ok", style: BOLD }] }] })
    const { t } = await panel(m, true)
    const spans = t.captureSpans().lines[1]!.spans
    const red = spans.find((s) => s.text.startsWith("red"))!
    expect(red.fg.equals(color(theme[ANSI_FIELDS[1]!]))).toBe(true)
    const ok = spans.find((s) => s.text.includes("ok"))!
    expect(ok.attributes & BOLD).toBe(BOLD)
  })

  test("focused, the terminal's cursor is the screen cursor", async () => {
    const { t } = await panel(withScreen(["$ ls", "$ x"]), true)
    // Column 2 of row 1 of the content, under the title; counted from 1.
    expect(t.captureSpans().cursor).toEqual([3, 3])
  })

  test("unfocused, the cursor is drawn as a block", async () => {
    const { t } = await panel(withScreen(["$ ls", "$ x"]), false)
    const spans = t.captureSpans().lines[2]!.spans
    let x = 0
    const at = spans.find((s) => {
      const hit = x <= 2 && 2 < x + s.width
      x += s.width
      return hit
    })!
    expect(at.bg.equals(color(theme.terminalCursor))).toBe(true)
  })

  test("a hidden cursor is not drawn", async () => {
    const { t } = await panel(withScreen(["$ ls", "$ x"], { row: 1, col: 2, visible: false }), false)
    const spans = t.captureSpans().lines[2]!.spans
    expect(spans.some((s) => s.bg.equals(color(theme.terminalCursor)))).toBe(false)
  })

  test("without terminals the panel says how to open one", async () => {
    const { t } = await panel(new TerminalModel(), true)
    expect(t.captureCharFrame()).toContain("Ctrl+Shift+` opens a terminal")
  })

  test("two terminals are listed in the header; a click selects one", async () => {
    const m = withScreen(["$"])
    m.add(2, "bash", false)
    const { t, events } = await panel(m, true)
    const header = t.captureCharFrame().split("\n")[0]!
    expect(header).toContain("1: sh")
    expect(header).toContain("2: bash")
    await t.mockMouse.click(header.indexOf("1: sh") + 1, 0)
    expect(events.actions).toEqual(["1"])
  })

  test("the workspace strip keeps the active session and controls reachable with one or many shells", async () => {
    const m = withScreen(["$ sh"])
    const { t, events, view } = await panel(m, true)
    view.sessionStrip = () => m.actions()
    const header = async (cols: number) => {
      t.resize(cols, 8)
      await t.renderOnce()
      return t.captureCharFrame().split("\n")[0]!
    }
    const first = await header(48)
    expect(first).toContain("1: sh")
    await t.mockMouse.click(first.indexOf("1: sh"), 0)
    for (let id = 2; id <= 15; id++) m.add(id, "shell-" + id, false)
    const many = await header(34)
    expect(many).toContain("15: ")
    expect(many).not.toContain("1: sh")
    await t.mockMouse.click(many.indexOf("15: "), 0)
    await t.mockMouse.scroll(3, 0, "up")
    await t.mockMouse.scroll(3, 0, "down")
    expect(events.actions).toEqual(["1", "15", "previous", "next"])
    for (const cols of [34, 19, 9]) {
      const row = await header(cols)
      const before = events.actions.length
      for (const label of ["+", "▾", "✎", "⊗"]) {
        expect(row).toContain(label)
        await t.mockMouse.click(row.indexOf(label), 0)
      }
      expect(events.actions.slice(before)).toEqual(["new", "list", "rename", "kill"])
    }
    const tiny = await header(4)
    await t.mockMouse.click(tiny.indexOf("▾"), 0)
    expect(events.actions.at(-1)).toBe("list")
  })

  test("each wide shell tab closes by id and minimizing leaves a selectable strip without resizing its PTY", async () => {
    const m = withScreen(["$ working"])
    m.add(2, "test", false)
    const { t, events, view } = await panel(m, false)
    view.sessionStrip = () => m.actions()
    t.resize(90, 8)
    await t.renderOnce()
    const header = t.captureCharFrame().split("\n")[0]!
    expect(header).toContain("−")
    expect(header.split("×")).toHaveLength(3)
    await t.mockMouse.click(header.indexOf("×"), 0)
    await t.mockMouse.click(header.lastIndexOf("×"), 0)
    expect(events.actions).toEqual(["close:1", "close:2"])
    await Bun.sleep(0)
    events.resized.length = 0
    view.height = 1
    await t.renderOnce()
    const collapsed = t.captureCharFrame().split("\n")[0]!
    expect(collapsed).toContain("▴")
    await t.mockMouse.click(collapsed.indexOf("2: test"), 0)
    expect(events.actions.at(-1)).toBe("2")
    expect(events.resized).toEqual([])
  })

  test("the tabs switch between PROBLEMS and TERMINAL", async () => {
    const problems: PanelContent = {
      id: "problems",
      title: "PROBLEMS",
      badge: () => 0,
      draw: (buf, x, y) => {
        buf.drawText("no problems", x, y, color(theme.fg), color(theme.panel))
        return null
      },
    }
    const { t, events } = await panel(withScreen(["$ shell"]), true, [problems])
    expect(t.captureCharFrame()).toContain("$ shell")
    const header = t.captureCharFrame().split("\n")[0]!
    await t.mockMouse.click(header.indexOf("PROBLEMS") + 1, 0)
    expect(events.selected).toEqual(["problems"])
  })
})
