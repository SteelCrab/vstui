import { describe, expect, test } from "bun:test"
import type { BufferState, DebugState } from "@vstui/protocol"
import { commandItems } from "../src/commands"
import { DEBUG_COMMANDS, debugContextKeys } from "../src/debug-commands"
import { compileBindings, defaultBindings, KeyResolver, keyLabelOf, type EntryLike } from "../src/keybindings"
import { chordOf } from "../src/keys"
import type { KeyInput } from "../src/keymap"
import { bindingFilter, contextKeys, type ContextSource } from "../src/workbench-keys"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

const idle: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }
const session = (state: "running" | "stopped") => ({ name: "Run", type: "lldb", state, reason: null, supportsSetVariable: true })
const stopped = { ...idle, session: session("stopped") }
const running = { ...idle, session: session("running") }
const tab = { path: "/w/main.py", language: "python", readOnly: false, cursorCount: 1, frame: { lines: [] } } as unknown as BufferState

function source(debug: DebugState, over: Partial<ContextSource> = {}): ContextSource {
  return {
    focus: "editor",
    pickerOpen: false,
    sidebarOpen: true,
    sidebarView: "explorer",
    sidebarTextInput: false,
    findOpen: false,
    panelOpen: false,
    panelView: null,
    terminalCount: 0,
    suggestOpen: false,
    renameOpen: false,
    hoverOpen: false,
    trusted: true,
    tab,
    settings: {},
    extra: new Map(),
    platform: "linux",
    debug,
    ...over,
  }
}

/** The command keys run, as the workbench resolves them, with `user` keybindings.json entries. */
function keys(user: EntryLike[] = []) {
  const r = new KeyResolver()
  r.bindings = compileBindings(defaultBindings(), [], user).bindings
  const press = (k: KeyInput, s: ContextSource) => {
    const terminal = s.focus === "panel" && s.panelView === "terminal" && s.terminalCount > 0
    const res = r.press(chordOf(k)!, bindingFilter(contextKeys(s), s.pickerOpen, terminal))
    return res.kind === "run" ? res.binding.command : res.kind
  }
  return { press, bindings: r.bindings }
}

describe("context keys", () => {
  test("say whether a session runs and in what state", () => {
    expect(debugContextKeys(idle, false)).toMatchObject({ inDebugMode: false, debugState: "inactive", breakpointsExist: false })
    expect(debugContextKeys(stopped, true)).toMatchObject({ inDebugMode: true, debugState: "stopped", debugType: "lldb", inDebugRepl: true })
  })

  test("are the workbench's context keys; the Debug Console is the repl", () => {
    const get = contextKeys(source(stopped, { focus: "panel", panelOpen: true, panelView: "debugConsole" }))
    expect([get("inDebugMode"), get("debugState"), get("inDebugRepl"), get("activePanel")]).toEqual([true, "stopped", true, "workbench.panel.repl"])
    const none = contextKeys({ ...source(idle), debug: undefined })
    expect([none("inDebugMode"), none("debugState")]).toEqual([false, "inactive"])
  })
})

describe("keys", () => {
  const { press } = keys()

  test("F5 starts without a session and continues a stopped one", () => {
    expect(press(key("f5"), source(idle))).toBe("workbench.action.debug.start")
    expect(press(key("f5"), source(stopped))).toBe("workbench.action.debug.continue")
    expect(press(key("f5"), source(running))).toBe("none")
  })

  test("the stepping keys work while stopped, F6 while running", () => {
    expect(press(key("f10"), source(stopped))).toBe("workbench.action.debug.stepOver")
    expect(press(key("f11"), source(stopped))).toBe("workbench.action.debug.stepInto")
    expect(press(key("f11", { shift: true }), source(stopped))).toBe("workbench.action.debug.stepOut")
    expect(press(key("f10"), source(running))).toBe("none")
    expect(press(key("f6"), source(running))).toBe("workbench.action.debug.pause")
    expect(press(key("f5", { shift: true }), source(running))).toBe("workbench.action.debug.stop")
    expect(press(key("f5", { shift: true }), source(idle))).toBe("none")
    expect(press(key("f5", { ctrl: true, shift: true }), source(stopped))).toBe("workbench.action.debug.restart")
  })

  test("F9 toggles a breakpoint in the editor only", () => {
    expect(press(key("f9"), source(idle))).toBe("editor.debug.action.toggleBreakpoint")
    expect(press(key("f9"), source(idle, { focus: "sidebar" }))).toBe("none")
  })

  test("views, and Ctrl+K Ctrl+I: the debug hover while debugging, else the language hover", () => {
    expect(press(key("d", { ctrl: true, shift: true }), source(idle))).toBe("workbench.view.debug")
    expect(press(key("y", { ctrl: true, shift: true }), source(idle))).toBe("workbench.debug.action.toggleRepl")
    for (const second of [key("i", { ctrl: true }), key("tab")]) {
      expect(press(key("k", { ctrl: true }), source(stopped))).toBe("chord")
      expect(press(second, source(stopped))).toBe("editor.debug.action.showDebugHover")
      expect(press(key("k", { ctrl: true }), source(idle))).toBe("chord")
      expect(press(second, source(idle))).toBe("editor.action.showHover")
    }
  })

  test("a focused terminal keeps the session keys, as VS Code skips the shell for them; F9 goes to the shell", () => {
    const terminal = (debug: DebugState) => source(debug, { focus: "panel", panelOpen: true, panelView: "terminal", terminalCount: 1 })
    expect(press(key("f5"), terminal(idle))).toBe("workbench.action.debug.start")
    expect(press(key("f10"), terminal(stopped))).toBe("workbench.action.debug.stepOver")
    expect(press(key("f11", { shift: true }), terminal(stopped))).toBe("workbench.action.debug.stepOut")
    expect(press(key("f6"), terminal(running))).toBe("workbench.action.debug.pause")
    expect(press(key("f5", { shift: true }), terminal(running))).toBe("workbench.action.debug.stop")
    expect(press(key("f5", { ctrl: true, shift: true }), terminal(running))).toBe("workbench.action.debug.restart")
    expect(press(key("f9"), terminal(idle))).toBe("none")
    expect(press(key("d", { ctrl: true, shift: true }), terminal(idle))).toBe("none")
  })

  test("keybindings.json moves F9 to another key", () => {
    const user = keys([
      { key: "f9", command: "-editor.debug.action.toggleBreakpoint" },
      { key: "ctrl+alt+b", command: "editor.debug.action.toggleBreakpoint", when: "editorTextFocus" },
    ])
    expect(user.press(key("f9"), source(idle))).toBe("none")
    expect(user.press(key("b", { ctrl: true, meta: true }), source(idle))).toBe("editor.debug.action.toggleBreakpoint")
    expect(keyLabelOf(user.bindings, "editor.debug.action.toggleBreakpoint")).toBe("Ctrl+Alt+B")
  })
})

describe("the table", () => {
  test("uses VS Code's ids, once each", () => {
    const ids = DEBUG_COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain("editor.debug.action.toggleBreakpoint")
    expect(ids).toContain("workbench.view.debug")
  })

  test("the commands are in the command palette with their keys", () => {
    const bindings = defaultBindings()
    const items = commandItems("Debug: Toggle Breakpoint", [], (id) => keyLabelOf(bindings, id))
    expect(items[0]).toMatchObject({ id: "editor.debug.action.toggleBreakpoint", label: "Debug: Toggle Breakpoint", keys: "F9" })
    expect(keyLabelOf(bindings, "workbench.action.debug.restart")).toBe("Ctrl+Shift+F5")
    expect(keyLabelOf(bindings, "editor.debug.action.showDebugHover")).toBe("Ctrl+K Ctrl+I")
    expect(keyLabelOf(bindings, "workbench.action.debug.configure")).toBeUndefined()
  })
})
