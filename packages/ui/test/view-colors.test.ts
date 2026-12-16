import { afterEach, describe, expect, test } from "bun:test"
import type { Problem } from "@vstui/protocol"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { CompletionModel, CompletionWidget } from "../src/completion"
import { HoverModel, HoverWidget } from "../src/hover"
import { PanelView, type PanelContent } from "../src/panel"
import { ProblemsContent, ProblemsModel } from "../src/problems"
import { StatusBar } from "../src/panels"
import { ScmModel, ScmView } from "../src/scm-view"
import { applyTheme, color, currentTheme, rowFg } from "../src/theme"

// Each field gets a color no other field has, so a span shows which field
// drew it.
const COLORS = {
  panelBg: "#010203",
  panelBorder: "#020304",
  panelTitleActive: "#030405",
  panelTitleInactive: "#040506",
  editorError: "#050607",
  editorWarning: "#060708",
  hoverBg: "#070809",
  hoverFg: "#08090a",
  hoverBorder: "#090a0b",
  suggestBg: "#0a0b0c",
  suggestFg: "#0b0c0d",
  suggestSelectedBg: "#0c0d0e",
  suggestSelectedFg: "#0d0e0f",
  suggestHighlight: "#0e0f10",
  treeSelectedFocused: "#0f1011",
  listSelectionFg: "#101112",
  button: "#111213",
  buttonFg: "#121314",
  countBadgeBg: "#131415",
  countBadgeFg: "#141516",
  statusBar: "#151617",
  statusBarFg: "#161718",
  statusBarWarningBg: "#171819",
  statusBarWarningFg: "#18191a",
  statusBarErrorBg: "#191a1b",
  statusBarErrorFg: "#1a1b1c",
  added: "#1b1c1d",
  untracked: "#1c1d1e",
  fg: "#1d1e1f",
  dim: "#1e1f20",
  bright: "#1f2021",
}

const before = currentTheme()
let t: TestRendererSetup | null = null

afterEach(async () => {
  await t?.dispose()
  t = null
  applyTheme(before)
})

async function render(add: (t: TestRendererSetup) => void): Promise<TestRendererSetup> {
  applyTheme({ ...before, colors: { ...before.colors, ...COLORS } })
  t = await createTestRenderer({ width: 50, height: 10 })
  add(t)
  await t.renderOnce()
  return t
}

/** The colors of the cell where `text` starts. */
function cellOf(t: TestRendererSetup, text: string): { fg: string; bg: string } {
  const frame = t.captureSpans()
  for (const line of frame.lines) {
    for (const span of line.spans) {
      if (span.text.includes(text)) return { fg: hexOf(span.fg), bg: hexOf(span.bg) }
    }
  }
  throw new Error(`no ${text} on the screen`)
}

function hexOf(c: ReturnType<typeof color>): string {
  for (const hex of Object.values(COLORS)) if (c.equals(color(hex))) return hex
  return "other"
}

const problem = (line: number, message: string, severity: Problem["severity"]): Problem => ({ line, column: 0, endLine: line, endColumn: 1, severity, message })

describe("the views draw with the theme's own fields", () => {
  test("the panel: titles on the panel background, problem colors, the focused selected row and the count badge", async () => {
    const problems = new ProblemsModel("/w")
    problems.set("/w/a.rs", [problem(0, "bad type", "error"), problem(1, "unused", "warning")])
    const other: PanelContent = { id: "terminal", title: "TERMINAL", badge: () => 0, draw: () => null }
    const t = await render((t) => {
      const view = new PanelView(t.renderer, { click: () => {}, select: () => {}, close: () => {}, scroll: () => {}, action: () => {} })
      view.tabs = [new ProblemsContent(problems), other]
      view.activeId = "problems"
      view.visible = true
      view.hasFocus = true
      view.height = 8
      t.renderer.root.add(view)
    })
    // VS Code's panel title is on the panel's background.
    expect(cellOf(t, "PROBLEMS")).toEqual({ fg: COLORS.panelTitleActive, bg: COLORS.panelBg })
    expect(cellOf(t, "TERMINAL")).toEqual({ fg: COLORS.panelTitleInactive, bg: COLORS.panelBg })
    // The first problem is the selected row: all its text in the list's
    // selection color; the icon keeps its severity color.
    expect(cellOf(t, "⊗").fg).toBe(COLORS.editorError)
    expect(cellOf(t, "bad type")).toEqual({ fg: COLORS.listSelectionFg, bg: COLORS.treeSelectedFocused })
    expect(cellOf(t, "⚠")).toEqual({ fg: COLORS.editorWarning, bg: COLORS.panelBg })
    expect(cellOf(t, " 2 ")).toEqual({ fg: COLORS.countBadgeFg, bg: COLORS.countBadgeBg })
  })

  test("source control: the Commit button, and the focused selected row in the selection color", async () => {
    const model = new ScmModel()
    const repo = { root: "/r", branch: "main", upstream: null, ahead: 0, behind: 0, merge: [], staged: [], truncated: false }
    model.setStatus({ repo: { ...repo, changes: [{ path: "readme.md", kind: "untracked", origPath: null }, { path: "zz.md", kind: "untracked", origPath: null }] }, gitMissing: false })
    model.field = "list"
    model.selected = 1
    const t = await render((t) => {
      const view = new ScmView(t.renderer, model, {} as never)
      view.visible = true
      view.hasFocus = true
      t.renderer.root.add(view)
    })
    expect(cellOf(t, "Commit")).toEqual({ fg: COLORS.buttonFg, bg: COLORS.button })
    expect(cellOf(t, "readme.md")).toEqual({ fg: COLORS.listSelectionFg, bg: COLORS.treeSelectedFocused })
    const row = t.captureSpans().lines.find((l) => l.spans.some((s) => s.text.includes("readme.md")))!
    const tail = row.spans.find((s) => s.text.trim() === "U")!
    expect(hexOf(tail.fg)).toBe(COLORS.listSelectionFg)
    expect(cellOf(t, "zz.md").fg).toBe(COLORS.untracked)
  })

  test("the status bar: Restricted Mode and an error on VS Code's item colors", async () => {
    const t = await render((t) => {
      const bar = new StatusBar(t.renderer)
      bar.workspace = "ws"
      bar.restricted = true
      bar.message = { text: "it broke", error: true }
      t.renderer.root.add(bar)
    })
    expect(cellOf(t, "Restricted Mode")).toEqual({ fg: COLORS.statusBarWarningFg, bg: COLORS.statusBarWarningBg })
    expect(cellOf(t, "it broke")).toEqual({ fg: COLORS.statusBarErrorFg, bg: COLORS.statusBarErrorBg })
  })

  test("rowFg: the focused selected row's text is in the list's selection color", () => {
    applyTheme({ ...before, colors: { ...before.colors, ...COLORS } })
    expect(hexOf(rowFg(true, COLORS.untracked))).toBe(COLORS.listSelectionFg)
    expect(hexOf(rowFg(false, COLORS.untracked))).toBe(COLORS.untracked)
  })

  test("the hover: its background, text and border", async () => {
    const model = new HoverModel()
    model.show({ text: "hello", markdown: false }, { row: 0, col: 0 }, "keyboard")
    const t = await render((t) => {
      const w = new HoverWidget(t.renderer, model)
      w.place(2, 6, { x: 0, y: 0, width: 50, height: 10 })
      w.visible = true
      t.renderer.root.add(w)
    })
    expect(cellOf(t, "hello")).toEqual({ fg: COLORS.hoverFg, bg: COLORS.hoverBg })
    expect(cellOf(t, "╭")).toEqual({ fg: COLORS.hoverBorder, bg: COLORS.hoverBg })
  })

  test("the suggest list: rows, the selected row and the matched letters", async () => {
    const entry = (label: string) => ({ label, kind: 3, filterText: label, sortText: label, insertText: label, preselect: false })
    const model = new CompletionModel()
    model.set(7, { resultId: 1, items: [entry("bxa"), entry("bxc")], isIncomplete: false, prefix: "b" }, "")
    const t = await render((t) => {
      const w = new CompletionWidget(t.renderer, model, { accept: () => {} })
      w.place(2, 1, { x: 0, y: 0, width: 50, height: 10 })
      w.visible = true
      t.renderer.root.add(w)
    })
    expect(cellOf(t, "xa")).toEqual({ fg: COLORS.suggestSelectedFg, bg: COLORS.suggestSelectedBg })
    expect(cellOf(t, "xc")).toEqual({ fg: COLORS.suggestFg, bg: COLORS.suggestBg })
    const rows = t.captureSpans().lines.slice(2, 4)
    const b = rows.map((l) => l.spans.find((s) => s.text.startsWith("b"))!)
    expect(b.map((s) => hexOf(s.fg))).toEqual([COLORS.suggestHighlight, COLORS.suggestHighlight])
  })
})
