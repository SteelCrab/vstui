import { afterEach, describe, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { BufferState, RenderLine } from "@vstui/protocol"
import { EditorView } from "../src/editor-view"
import { color, theme } from "../src/theme"

const UNDERLINE = 8

function line(number: number, text: string, marks?: RenderLine["marks"]): RenderLine {
  return { number, text, spans: [], selections: [], matches: [], change: null, marks }
}

function state(lines: RenderLine[]): BufferState {
  return {
    bufferId: 1,
    seq: 1,
    path: "/w/a.rs",
    dirty: false,
    cursorLine: 1,
    cursorCol: 1,
    cursorCount: 1,
    version: 1,
    isVirtual: false,
    readOnly: false,
    frame: { lines, cursors: [{ row: 0, col: 0, primary: true }], lineCount: lines.length, top: 0, left: 0 },
  }
}

describe("EditorView", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    await t?.dispose()
    t = null
  })

  async function view(s: BufferState) {
    t = await createTestRenderer({ width: 30, height: 5 })
    const events = { clicks: [] as unknown[], hovers: [] as unknown[], definitions: [] as unknown[] }
    const v = new EditorView(t.renderer, {
      click: (row, col, extend) => events.clicks.push([row, col, extend]),
      scroll: () => {},
      resize: () => {},
      hover: (cell) => events.hovers.push(cell),
      definition: (row, col) => events.definitions.push([row, col]),
    })
    v.state = s
    t.renderer.root.add(v)
    await t.renderOnce()
    return { t, v, events }
  }

  test("problems are underlined with a tint of their severity, and marked in the gutter", async () => {
    const { t } = await view(state([line(1, "let x = y;", [{ start: 8, end: 9, severity: "error" }]), line(2, "ok")]))
    const spans = t.captureSpans().lines[0]!.spans
    const y = spans.find((s) => s.text.includes("y"))!
    expect(y.text).toBe("y")
    expect(y.attributes & UNDERLINE).toBe(UNDERLINE)
    expect(y.bg.equals(color(theme.errorBg))).toBe(true)
    const plain = spans.find((s) => s.text.includes("let"))!
    expect(plain.attributes & UNDERLINE).toBe(0)
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]!.startsWith("●")).toBe(true)
    expect(rows[1]!.startsWith("●")).toBe(false)
  })

  test("a problem past the end of the text marks the cell after it", async () => {
    const { t } = await view(state([line(1, "ab", [{ start: 2, end: 3, severity: "warning" }])]))
    const spans = t.captureSpans().lines[0]!.spans
    const after = spans.find((s) => s.attributes & UNDERLINE)!
    expect(after.bg.equals(color(theme.warningBg))).toBe(true)
  })

  test("the mouse resting on text asks for a hover at its cell; leaving the text drops it", async () => {
    const { t, v, events } = await view(state([line(1, "fn main() {}")]))
    await t.mockMouse.moveTo(v.gutter() + 4, 0)
    expect(events.hovers).toEqual([{ row: 0, col: 4 }])
    await t.mockMouse.moveTo(1, 0)
    expect(events.hovers).toEqual([{ row: 0, col: 4 }, null])
  })

  test("ctrl+click goes to the definition", async () => {
    const { t, v, events } = await view(state([line(1, "fn main() {}")]))
    await t.mockMouse.click(v.gutter() + 3, 0, 0, { modifiers: { ctrl: true } })
    expect(events.definitions).toEqual([[0, 3]])
    expect(events.clicks).toEqual([[0, 3, false]])
  })
})
