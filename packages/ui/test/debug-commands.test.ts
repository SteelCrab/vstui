import { describe, expect, test } from "bun:test"
import type { DebugState } from "@vstui/protocol"
import { DEBUG_COMMANDS, debugContextKeys, debugKeyCommand, evaluateWhen, keysLabel } from "../src/debug-commands"
import { commandItems } from "../src/commands"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

const idle: DebugState = { session: null, threads: [], threadId: null, frames: [], frameId: null, scopes: [], watches: [], breakpoints: [], stop: 0 }
const session = (state: "running" | "stopped") => ({ name: "Run", type: "lldb", state, reason: null, supportsSetVariable: true })

describe("context keys", () => {
  test("say whether a session runs and in what state", () => {
    expect(debugContextKeys({ state: idle, editorTextFocus: true, inDebugRepl: false })).toMatchObject({
      inDebugMode: false,
      debugState: "inactive",
      editorTextFocus: true,
    })
    const stopped = debugContextKeys({ state: { ...idle, session: session("stopped") }, editorTextFocus: false, inDebugRepl: true })
    expect(stopped).toMatchObject({ inDebugMode: true, debugState: "stopped", debugType: "lldb", inDebugRepl: true })
  })
})

describe("when clauses", () => {
  const ctx = { inDebugMode: true, debugState: "stopped", editorTextFocus: false }
  test("names, negation, equality, and, or", () => {
    expect(evaluateWhen(undefined, ctx)).toBe(true)
    expect(evaluateWhen("inDebugMode", ctx)).toBe(true)
    expect(evaluateWhen("!inDebugMode", ctx)).toBe(false)
    expect(evaluateWhen("debugState == 'stopped'", ctx)).toBe(true)
    expect(evaluateWhen("debugState != 'stopped'", ctx)).toBe(false)
    expect(evaluateWhen("inDebugMode && editorTextFocus", ctx)).toBe(false)
    expect(evaluateWhen("editorTextFocus || debugState == 'stopped'", ctx)).toBe(true)
    expect(evaluateWhen("unknownKey", ctx)).toBe(false)
  })
})

describe("keys", () => {
  const keys = (state: DebugState, editorTextFocus = true) => debugContextKeys({ state, editorTextFocus, inDebugRepl: false })
  const stopped = { ...idle, session: session("stopped") }
  const running = { ...idle, session: session("running") }

  test("F5 starts without a session and continues a stopped one", () => {
    expect(debugKeyCommand(key("f5"), keys(idle))?.id).toBe("workbench.action.debug.start")
    expect(debugKeyCommand(key("f5"), keys(stopped))?.id).toBe("workbench.action.debug.continue")
    expect(debugKeyCommand(key("f5"), keys(running))).toBeNull()
  })

  test("the stepping keys work while stopped, F6 while running", () => {
    expect(debugKeyCommand(key("f10"), keys(stopped))?.action).toBe("stepOver")
    expect(debugKeyCommand(key("f11"), keys(stopped))?.action).toBe("stepInto")
    expect(debugKeyCommand(key("f11", { shift: true }), keys(stopped))?.action).toBe("stepOut")
    expect(debugKeyCommand(key("f10"), keys(running))).toBeNull()
    expect(debugKeyCommand(key("f6"), keys(running))?.action).toBe("pause")
    expect(debugKeyCommand(key("f5", { shift: true }), keys(running))?.action).toBe("stop")
    expect(debugKeyCommand(key("f5", { shift: true }), keys(idle))).toBeNull()
    expect(debugKeyCommand(key("f5", { ctrl: true, shift: true }), keys(stopped))?.action).toBe("restart")
  })

  test("F9 toggles a breakpoint in the editor only", () => {
    expect(debugKeyCommand(key("f9"), keys(idle))?.action).toBe("toggleBreakpoint")
    expect(debugKeyCommand(key("f9"), keys(idle, false))).toBeNull()
  })

  test("views, and the Ctrl+K Ctrl+I chord while debugging", () => {
    expect(debugKeyCommand(key("d", { ctrl: true, shift: true }), keys(idle))?.action).toBe("showView")
    expect(debugKeyCommand(key("y", { ctrl: true, shift: true }), keys(idle))?.action).toBe("toggleRepl")
    expect(debugKeyCommand(key("i", { ctrl: true }), keys(stopped), "ctrl+k")?.action).toBe("showHover")
    // Without the Kitty keyboard protocol Ctrl+I arrives as Tab.
    expect(debugKeyCommand(key("tab"), keys(stopped), "ctrl+k")?.action).toBe("showHover")
    expect(debugKeyCommand(key("i", { ctrl: true }), keys(idle), "ctrl+k")).toBeNull()
    expect(debugKeyCommand(key("i", { ctrl: true }), keys(stopped))).toBeNull()
  })
})

describe("the table", () => {
  test("uses VS Code's ids, once each", () => {
    const ids = DEBUG_COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain("editor.debug.action.toggleBreakpoint")
    expect(ids).toContain("workbench.view.debug")
  })

  test("key labels are written as VS Code shows them", () => {
    const label = (id: string) => keysLabel(DEBUG_COMMANDS.find((c) => c.id === id)!)
    expect(label("workbench.action.debug.stop")).toBe("Shift+F5")
    expect(label("workbench.action.debug.restart")).toBe("Ctrl+Shift+F5")
    expect(label("editor.debug.action.showDebugHover")).toBe("Ctrl+K Ctrl+I")
    expect(label("workbench.action.debug.configure")).toBeUndefined()
  })

  test("the commands are in the command palette", () => {
    const items = commandItems("Debug: Toggle Breakpoint")
    expect(items[0]).toMatchObject({ id: "editor.debug.action.toggleBreakpoint", label: "Debug: Toggle Breakpoint", keys: "F9" })
  })
})
