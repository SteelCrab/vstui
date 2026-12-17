import { describe, expect, test } from "bun:test"
import type { DebugConfiguration, DebugState } from "@vstui/protocol"
import { DebugViewModel, rowText, type DebugRow } from "../src/debug-model"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods })

const config = (name: string): DebugConfiguration => ({ name, type: "lldb", request: "launch", source: ".vscode/launch.json", preLaunchTask: null, postDebugTask: null })

const idle: DebugState = {
  session: null,
  threads: [],
  threadId: null,
  frames: [],
  frameId: null,
  scopes: [],
  watches: [{ expression: "n", value: null, error: null, reference: 0 }],
  breakpoints: [
    { id: 1, path: "/w/main.c", line: 4, enabled: true, verified: false, condition: null, hitCondition: null, logMessage: null, message: null },
    { id: 2, path: "/w/util.c", line: 9, enabled: false, verified: false, condition: "i > 3", hitCondition: null, logMessage: null, message: null },
  ],
  stop: 0,
}

const stopped = (stop = 1): DebugState => ({
  ...idle,
  session: { name: "Run", type: "lldb", state: "stopped", reason: "breakpoint", supportsSetVariable: true },
  threads: [
    { id: 1, name: "main" },
    { id: 2, name: "worker" },
  ],
  threadId: 1,
  frames: [
    { id: 10, name: "main", path: "/w/main.c", line: 4, column: 5 },
    { id: 11, name: "start", path: null, line: 0, column: 0 },
  ],
  frameId: 10,
  scopes: [
    {
      name: "Locals",
      reference: 100,
      expensive: false,
      variables: [
        { name: "argc", value: "1", type: "int", reference: 0, evaluateName: "argc" },
        { name: "p", value: "{x=1, y=2}", type: "point", reference: 500, evaluateName: "p" },
      ],
    },
    { name: "Registers", reference: 999, expensive: true, variables: null },
  ],
  watches: [{ expression: "n", value: "42", error: null, reference: 0 }],
  stop,
})

const texts = (m: DebugViewModel) => m.rows().map(rowText)
const select = (m: DebugViewModel, find: (row: DebugRow) => boolean) => {
  const index = m.rows().findIndex(find)
  expect(index).toBeGreaterThanOrEqual(0)
  m.selectRow(index)
}

describe("the Run and Debug view", () => {
  test("without configurations it offers to create launch.json", () => {
    const m = new DebugViewModel()
    m.setState(idle)
    expect(texts(m).slice(0, 2)).toEqual(["No configurations in launch.json.", "Create a launch.json File"])
    select(m, (r) => r.kind === "openLaunch")
    expect(m.key(key("return"))).toEqual({ kind: "configure" })
  })

  test("the configuration row starts the chosen configuration", () => {
    const m = new DebugViewModel()
    m.setConfigurations([config("Run"), config("Attach")])
    m.setState(idle)
    expect(texts(m)[0]).toBe("▷ Run")
    select(m, (r) => r.kind === "config")
    expect(m.key(key("return"))).toEqual({ kind: "selectAndStart" })
    expect(m.click(0, 1)).toEqual({ kind: "start" })
  })

  test("sections list watches and breakpoints without a session", () => {
    const m = new DebugViewModel()
    m.setState(idle)
    expect(texts(m)).toEqual([
      "No configurations in launch.json.",
      "Create a launch.json File",
      "▾ VARIABLES",
      "▾ WATCH",
      "n: not available",
      "+ Add Expression",
      "▾ CALL STACK",
      "▾ BREAKPOINTS",
      "☑ main.c 4",
      "☐ util.c 9 i > 3",
    ])
  })

  test("a stop shows the variables, watches and stack", () => {
    const m = new DebugViewModel()
    m.setConfigurations([config("Run")])
    m.setState(stopped())
    expect(texts(m).slice(1, 13)).toEqual([
      "▾ VARIABLES",
      "▾ Locals",
      "argc: 1",
      "▸ p: {x=1, y=2}",
      "▸ Registers",
      "▾ WATCH",
      "n: 42",
      "+ Add Expression",
      "▾ CALL STACK",
      "▾ main PAUSED ON BREAKPOINT",
      "main main.c 4",
      "start",
    ])
    expect(texts(m)).toContain("worker")
  })

  test("expanding fetches children once, and they show again after the next stop", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "variable" && r.variable.name === "p")
    expect(m.key(key("right"))).toEqual({ kind: "fetch", reference: 500 })
    expect(texts(m)).toContain("loading…")
    m.setChildren(500, [{ name: "x", value: "1", type: "int", reference: 0, evaluateName: "p.x" }])
    expect(texts(m)).toContain("x: 1")
    expect(m.key(key("left"))).toBeNull()
    expect(texts(m)).not.toContain("x: 1")
    expect(m.key(key("return"))).toBeNull()
    expect(texts(m)).toContain("x: 1")
    // The next stop drops the values; the expanded node is fetched again.
    m.setState(stopped(2))
    expect(m.missing()).toEqual([500])
    m.setChildren(500, [{ name: "x", value: "5", type: "int", reference: 0, evaluateName: "p.x" }])
    expect(texts(m)).toContain("x: 5")
    expect(m.missing()).toEqual([])
  })

  test("children asked for before the next stop are dropped when they come after it", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "variable" && r.variable.name === "p")
    expect(m.key(key("right"))).toEqual({ kind: "fetch", reference: 500 })
    const asked = m.generation
    m.setState(stopped(2))
    expect(m.missing()).toEqual([500])
    // The answer for the first stop comes late: reference 500 is another variable now.
    m.setChildren(500, [{ name: "x", value: "1", type: "int", reference: 0, evaluateName: "p.x" }], asked)
    expect(texts(m)).not.toContain("x: 1")
    expect(texts(m)).toContain("loading…")
    m.setChildren(500, [{ name: "x", value: "5", type: "int", reference: 0, evaluateName: "p.x" }], m.generation)
    expect(texts(m)).toContain("x: 5")
  })

  test("the selection stays on its row while the rows change under it", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "breakpoint" && r.breakpoint.id === 2)
    // A new frame is being read: no scopes for a moment, then they are back.
    m.setState({ ...stopped(), scopes: [] })
    expect(m.selected).toBeGreaterThan(0) // as a draw reads it
    m.setState(stopped())
    const row = m.rows()[m.selected]
    expect(row?.kind === "breakpoint" && row.breakpoint.id).toBe(2)
  })

  test("variables of a scope the server reads are not fetched again", () => {
    const m = new DebugViewModel()
    const state = stopped()
    m.setState({ ...state, scopes: state.scopes.map((s) => ({ ...s, variables: null })) })
    expect(texts(m)).toContain("loading…")
    expect(m.missing()).toEqual([])
  })

  test("an expensive scope is fetched when expanded", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "scope" && r.scope.name === "Registers")
    expect(m.key(key("return"))).toEqual({ kind: "fetch", reference: 999 })
  })

  test("a frame is selected with Enter", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "frame" && r.frame.id === 11)
    expect(m.key(key("return"))).toEqual({ kind: "frame", frame: stopped().frames[1]! })
  })

  test("watch expressions are added, edited and removed", () => {
    const m = new DebugViewModel()
    m.setState(idle)
    select(m, (r) => r.kind === "addWatch")
    expect(m.key(key("return"))).toBeNull()
    expect(m.editing).not.toBeNull()
    for (const ch of "a+b") m.key(key(ch))
    expect(m.key(key("return"))).toEqual({ kind: "setWatches", expressions: ["n", "a+b"] })
    expect(m.editing).toBeNull()
    select(m, (r) => r.kind === "watch")
    m.key(key("f2"))
    expect(m.editing?.input.text).toBe("n")
    m.key(key("backspace"))
    for (const ch of "m") m.key(key(ch))
    expect(m.key(key("return"))).toEqual({ kind: "setWatches", expressions: ["m"] })
    select(m, (r) => r.kind === "watch")
    expect(m.key(key("delete"))).toEqual({ kind: "setWatches", expressions: [] })
    select(m, (r) => r.kind === "addWatch")
    m.key(key("return"))
    expect(m.key(key("escape"))).toBeNull()
    expect(m.editing).toBeNull()
  })

  test("breakpoints: Space enables, Enter opens, Delete removes", () => {
    const m = new DebugViewModel()
    m.setState(idle)
    select(m, (r) => r.kind === "breakpoint" && r.breakpoint.id === 2)
    expect(m.key(key("space"))).toEqual({ kind: "enableBreakpoint", id: 2, enabled: true })
    expect(m.key(key("return"))).toEqual({ kind: "openBreakpoint", breakpoint: idle.breakpoints[1]! })
    expect(m.key(key("delete"))).toEqual({ kind: "removeBreakpoint", id: 2 })
  })

  test("a variable's value is set with F2 when the adapter can", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "variable" && r.variable.name === "argc")
    expect(m.key(key("f2"))).toEqual({ kind: "setValue", reference: 100, variable: stopped().scopes[0]!.variables![0]! })
  })

  test("Enter on a variable without children sets its value; a click does not", () => {
    const m = new DebugViewModel()
    m.setState(stopped())
    select(m, (r) => r.kind === "variable" && r.variable.name === "argc")
    expect(m.key(key("return"))).toEqual({ kind: "setValue", reference: 100, variable: stopped().scopes[0]!.variables![0]! })
    const index = m.rows().findIndex((r) => r.kind === "variable" && r.variable.name === "argc")
    expect(m.click(index, 6)).toBeNull()
  })

  test("a section header collapses its rows; Escape leaves the view", () => {
    const m = new DebugViewModel()
    m.setState(idle)
    select(m, (r) => r.kind === "section" && r.section === "breakpoints")
    m.key(key("return"))
    expect(texts(m)).not.toContain("☑ main.c 4")
    expect(texts(m)).toContain("▸ BREAKPOINTS")
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
  })
})
