import { afterEach, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { ScmRepo, ScmStatus } from "@vstui/protocol"
import { ScmModel, ScmView } from "../src/scm-view"
import { applyTheme, color, currentTheme, theme } from "../src/theme"

const original = currentTheme()
let terminal: TestRendererSetup | undefined

afterEach(async () => {
  await terminal?.dispose()
  terminal = undefined
  applyTheme(original)
})

function repository(extra: Partial<ScmRepo> = {}): ScmStatus {
  return {
    gitMissing: false,
    repo: {
      root: "/repo", branch: "main", ahead: 0, behind: 0, upstream: null, truncated: false,
      merge: [], staged: [], changes: [
        { path: "src/app.ts", kind: "modified", origPath: null },
        { path: "docs/help.md", kind: "untracked", origPath: null },
      ],
      ...extra,
    },
  }
}

async function setup(status = repository(), width = 38, height = 18) {
  const t = await createTestRenderer({ width, height })
  terminal = t
  const model = new ScmModel()
  model.setStatus(status)
  model.field = "list"
  model.selected = 1
  const events: string[] = []
  const view = new ScmView(t.renderer, model, {
    row: index => events.push("row " + index),
    action: (index, action) => events.push(action + " " + index),
    init: () => events.push("init"),
    focus: () => {
      model.field = "message"
      events.push("focus")
    },
    commit: () => events.push("commit"),
  })
  view.workspace = view.visible = view.hasFocus = true
  view.width = width
  t.renderer.root.add(view)
  await t.renderOnce()
  const row = (y: number) => t.captureCharFrame().split("\n")[y]!
  const span = (y: number, label: string) => {
    const item = t.captureSpans().lines[y]?.spans.find(s => s.text.includes(label))
    if (!item) throw new Error("Missing Git label " + label)
    return item
  }
  return { t, model, view, row, span, events }
}

test("workspace Git keeps the branch, actions, filenames and docked footer aligned", async () => {
  const { row, t, events } = await setup(repository({ branch: "feature/a-long-branch-name-for-review", ahead: 3, behind: 1 }))
  expect(row(1)).toContain("Git")
  expect(row(1)).toContain("… ↓1 ↑3")
  expect(row(4)).toContain("▾ Changes")
  expect(row(5)).toContain("app.ts  src")
  expect(row(5).indexOf("M")).toBe(row(6).indexOf("U"))
  expect(row(14)).toContain("Message (Enter to commit)")
  expect(row(16)).toContain("✓ Commit")
  await t.mockMouse.click(row(5).indexOf("app.ts"), 5)
  await t.mockMouse.click(row(5).indexOf("↶"), 5)
  await t.mockMouse.click(row(5).indexOf("+"), 5)
  await t.mockMouse.click(5, 13)
  await t.mockMouse.click(5, 14)
  await t.renderOnce()
  expect(row(14)).toContain("▎")
  await t.mockMouse.click(5, 16)
  expect(events).toEqual(["row 1", "discard 1", "stage 1", "focus", "commit"])
})

test("workspace colors distinguish filenames, status, hover, selection and commit controls", async () => {
  applyTheme({ ...original, workspace: {
    ...original.workspace,
    "git.background": "#171819", "git.foreground": "#c9cbcd",
    "git.header": "#e0e1e2", "git.branch": "#abadaf",
    "git.selectionBackground": "#313335", "git.selectionForeground": "#f0f1f2",
    "git.inputBackground": "#262728", "git.placeholder": "#b1b2b3",
    "git.buttonBackground": "#ffd399", "git.buttonForeground": "#211e1b",
  } })
  const { t, row, span, events } = await setup()
  expect(span(1, "Git").fg.equals(color("#e0e1e2"))).toBe(true)
  expect(span(1, "main").fg.equals(color("#abadaf"))).toBe(true)
  expect(span(5, "app.ts").bg.equals(color("#313335"))).toBe(true)
  expect(span(5, "app.ts").fg.equals(color("#f0f1f2"))).toBe(true)
  expect(span(6, "help.md").fg.equals(color("#c9cbcd"))).toBe(true)
  expect(span(6, "help.md").bg.equals(color("#171819"))).toBe(true)
  expect(span(6, "U").fg.equals(color(theme.untracked))).toBe(true)
  expect(span(14, "Message").bg.equals(color("#262728"))).toBe(true)
  expect(span(14, "Message").fg.equals(color("#b1b2b3"))).toBe(true)
  expect(span(16, "Commit").bg.equals(color("#ffd399"))).toBe(true)
  expect(span(16, "Commit").fg.equals(color("#211e1b"))).toBe(true)
  expect(row(6)).not.toContain("↶")
  await t.mockMouse.moveTo(9, 6)
  await t.renderOnce()
  expect(row(6)).toContain("↶")
  expect(span(6, "help.md").bg.equals(color("#171819"))).toBe(false)
  await t.mockMouse.click(row(6).indexOf("+"), 6)
  expect(events).toEqual(["stage 2"])
  await t.mockMouse.moveTo(10, 16)
  await t.renderOnce()
  expect(span(16, "Commit").bg.equals(color("#ffd399"))).toBe(false)
  expect(row(6)).not.toContain("↶")
})

test("short terminals keep Git controls compact, including the click positions", async () => {
  const { t, row, events, model } = await setup(repository(), 24, 10)
  expect(row(0)).toContain("Git")
  expect(row(0)).toContain("main")
  expect(row(1).trim()).toBe("Message")
  expect(row(2)).toContain("Commit")
  expect(row(3)).toContain("Changes")
  expect(row(4)).toContain("app.ts")
  await t.mockMouse.click(5, 1)
  model.message.set("a long message ending here")
  await t.renderOnce()
  expect(row(1)).toContain("ending here")
  await t.mockMouse.click(5, 2)
  await t.mockMouse.click(row(4).indexOf("+"), 4)
  expect(events).toEqual(["focus", "commit", "stage 1"])
})

test("scrolling keeps the same screen row hovered and the action targets the newly visible file", async () => {
  const changes: ScmRepo["changes"] = Array.from({ length: 15 }, (_, i) => ({ path: i + ".txt", kind: "modified", origPath: null }))
  const { t, row, events } = await setup(repository({ changes }), 32, 16)
  await t.mockMouse.moveTo(6, 6)
  await t.mockMouse.scroll(6, 6, "down")
  await t.renderOnce()
  expect(row(6)).toContain("4.txt")
  expect(row(6)).toContain("+")
  await t.mockMouse.click(row(6).indexOf("+"), 6)
  expect(events).toEqual(["stage 5"])
})

test("empty workspace and uninitialized repository have distinct non-destructive states", async () => {
  const { t, model, row, events } = await setup(repository({ changes: [] }))
  expect(row(4)).toContain("No changes")
  model.setStatus({ repo: null, gitMissing: false })
  await t.renderOnce()
  expect(row(3)).toContain("No git repository.")
  expect(row(4)).toContain("Initialize Repository")
  await t.mockMouse.click(10, 4)
  model.setStatus({ repo: null, gitMissing: true })
  await t.renderOnce()
  expect(row(3)).toContain("Git was not found.")
  expect(row(4).trim()).toBe("")
  await t.mockMouse.click(10, 4)
  expect(events).toEqual(["init"])
})

test("a spacious Git panel separates files and keeps blank lines inert", async () => {
  applyTheme({ ...original, workspace: { ...original.workspace, accent: undefined } })
  const { t, row, span, events } = await setup(repository(), 38, 26)
  expect(row(4)).toContain("Changes")
  expect(row(5).trim()).toBe("")
  expect(row(6)).toContain("app.ts")
  expect(row(7).trim()).toBe("")
  expect(row(8)).toContain("help.md")
  expect(span(6, "▎").fg.equals(color("#ff906c"))).toBe(true)
  await t.mockMouse.click(row(6).indexOf("↶"), 5)
  await t.mockMouse.click(row(6).indexOf("+"), 7)
  expect(events).toEqual([])
  await t.mockMouse.moveTo(7, 8)
  await t.renderOnce()
  expect(row(8)).toContain("+")
  await t.mockMouse.click(row(8).indexOf("+"), 8)
  await t.mockMouse.click(7, 6)
  await t.mockMouse.scroll(7, 6, "down")
  await t.renderOnce()
  expect(row(4)).toContain("Changes")
  expect(events).toEqual(["stage 2", "row 1"])
})

test("tall panels expand the controls and use the full painted height for clicks", async () => {
  const { t, view, row, span, events } = await setup(repository(), 38, 26)
  view.accent = "#89b3ef"
  expect(row(19)).toContain("Message")
  expect(row(23)).toContain("Commit")
  for (const y of [18, 19, 20]) await t.mockMouse.click(10, y)
  await t.renderOnce()
  expect(span(19, "▎").fg.equals(color("#89b3ef"))).toBe(true)
  await t.mockMouse.click(10, 21)
  await t.mockMouse.click(1, 23)
  await t.mockMouse.click(36, 23)
  for (const y of [22, 23, 24]) await t.mockMouse.click(10, y)
  await t.mockMouse.click(10, 25)
  expect(events).toEqual(["focus", "focus", "focus", "commit", "commit", "commit"])
})

test("overflow uses compact rows and keeps selection visible when the panel shrinks", async () => {
  const changes: ScmRepo["changes"] = Array.from({ length: 15 }, (_, i) => ({ path: i + ".txt", kind: "modified", origPath: null }))
  const { t, model, row, events } = await setup(repository({ changes }), 38, 26)
  expect(row(5)).toContain("0.txt")
  expect(row(16)).toContain("11.txt")
  expect(row(17).trim()).toBe("")
  model.selected = 15
  await t.renderOnce()
  expect(row(16)).toContain("14.txt")
  await t.mockMouse.click(row(16).indexOf("+"), 16)
  t.resize(38, 22)
  await t.renderOnce()
  expect(row(12)).toContain("14.txt")
  expect(row(13).trim()).toBe("")
  expect(row(15)).toContain("Message")
  await t.mockMouse.click(row(12).indexOf("+"), 12)
  expect(events).toEqual(["stage 15", "stage 15"])
})
