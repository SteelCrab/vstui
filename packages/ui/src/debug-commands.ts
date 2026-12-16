// Run and Debug commands, in the shape of VS Code's command and keybinding
// contributions: one table with VS Code's ids, key strings and `when`
// clauses. The context keys the clauses read come from `debugContextKeys`.

import type { DebugState } from "@vstui/protocol"
import type { KeyInput } from "./keymap"

/** What a debug command does; the workbench's debug side runs it. */
export type DebugIntent =
  | "start"
  | "selectAndStart"
  | "continue"
  | "pause"
  | "stepOver"
  | "stepInto"
  | "stepOut"
  | "restart"
  | "stop"
  | "toggleBreakpoint"
  | "conditionalBreakpoint"
  | "logPoint"
  | "removeAllBreakpoints"
  | "enableAllBreakpoints"
  | "disableAllBreakpoints"
  | "addToWatch"
  | "showHover"
  | "showView"
  | "toggleRepl"
  | "configure"

/** A VS Code key string, such as `shift+f5` or the chord `ctrl+k ctrl+i`,
 * with the `when` clause it needs. */
export type Keybinding = string | { key: string; when: string }

export type DebugCommand = { id: string; title: string; keys?: Keybinding[]; when?: string; action: DebugIntent }

const STOPPED = "debugState == 'stopped'"

export const DEBUG_COMMANDS: DebugCommand[] = [
  { id: "workbench.action.debug.start", title: "Debug: Start Debugging", keys: [{ key: "f5", when: "!inDebugMode" }], action: "start" },
  { id: "workbench.action.debug.selectandstart", title: "Debug: Select and Start Debugging", action: "selectAndStart" },
  { id: "workbench.action.debug.continue", title: "Debug: Continue", keys: [{ key: "f5", when: STOPPED }], when: "inDebugMode", action: "continue" },
  { id: "workbench.action.debug.pause", title: "Debug: Pause", keys: [{ key: "f6", when: "debugState == 'running'" }], when: "inDebugMode", action: "pause" },
  { id: "workbench.action.debug.stepOver", title: "Debug: Step Over", keys: [{ key: "f10", when: STOPPED }], when: "inDebugMode", action: "stepOver" },
  { id: "workbench.action.debug.stepInto", title: "Debug: Step Into", keys: [{ key: "f11", when: STOPPED }], when: "inDebugMode", action: "stepInto" },
  { id: "workbench.action.debug.stepOut", title: "Debug: Step Out", keys: [{ key: "shift+f11", when: STOPPED }], when: "inDebugMode", action: "stepOut" },
  { id: "workbench.action.debug.restart", title: "Debug: Restart", keys: [{ key: "ctrl+shift+f5", when: "inDebugMode" }], when: "inDebugMode", action: "restart" },
  { id: "workbench.action.debug.stop", title: "Debug: Stop", keys: [{ key: "shift+f5", when: "inDebugMode" }], when: "inDebugMode", action: "stop" },
  {
    id: "editor.debug.action.toggleBreakpoint",
    title: "Debug: Toggle Breakpoint",
    keys: [{ key: "f9", when: "editorTextFocus" }],
    action: "toggleBreakpoint",
  },
  { id: "editor.debug.action.conditionalBreakpoint", title: "Debug: Add Conditional Breakpoint...", action: "conditionalBreakpoint" },
  { id: "editor.debug.action.addLogPoint", title: "Debug: Add Logpoint...", action: "logPoint" },
  { id: "workbench.debug.viewlet.action.removeAllBreakpoints", title: "Debug: Remove All Breakpoints", action: "removeAllBreakpoints" },
  { id: "workbench.debug.viewlet.action.enableAllBreakpoints", title: "Debug: Enable All Breakpoints", action: "enableAllBreakpoints" },
  { id: "workbench.debug.viewlet.action.disableAllBreakpoints", title: "Debug: Disable All Breakpoints", action: "disableAllBreakpoints" },
  { id: "editor.debug.action.selectionToWatch", title: "Debug: Add to Watch", action: "addToWatch" },
  {
    id: "editor.debug.action.showDebugHover",
    title: "Debug: Show Hover",
    keys: [{ key: "ctrl+k ctrl+i", when: "editorTextFocus && inDebugMode" }],
    when: "inDebugMode",
    action: "showHover",
  },
  { id: "workbench.view.debug", title: "View: Show Run and Debug", keys: ["ctrl+shift+d"], action: "showView" },
  { id: "workbench.debug.action.toggleRepl", title: "View: Toggle Debug Console", keys: ["ctrl+shift+y"], action: "toggleRepl" },
  { id: "workbench.action.debug.configure", title: "Debug: Open launch.json", action: "configure" },
]

export type ContextKeys = Record<string, string | boolean>

/** The context keys of the debug `when` clauses (VS Code's names). */
export function debugContextKeys(s: { state: DebugState; editorTextFocus: boolean; inDebugRepl: boolean }): ContextKeys {
  const session = s.state.session
  return {
    inDebugMode: session !== null,
    debugState: session ? session.state : "inactive",
    debugType: session?.type ?? "",
    breakpointsExist: s.state.breakpoints.length > 0,
    editorTextFocus: s.editorTextFocus,
    inDebugRepl: s.inDebugRepl,
  }
}

/** Whether a `when` clause holds: names, `!`, `==` and `!=` with a quoted
 * value, `&&` and `||`. No clause always holds. */
export function evaluateWhen(when: string | undefined, ctx: ContextKeys): boolean {
  if (!when?.trim()) return true
  return when.split("||").some((any) => any.split("&&").every((term) => evaluateTerm(term.trim(), ctx)))
}

function evaluateTerm(term: string, ctx: ContextKeys): boolean {
  const compare = /^([\w.]+)\s*(==|!=)\s*'([^']*)'$/.exec(term)
  if (compare) return (String(ctx[compare[1]!] ?? "") === compare[3]) === (compare[2] === "==")
  if (term.startsWith("!")) return !evaluateTerm(term.slice(1).trim(), ctx)
  return ctx[term] === true || (typeof ctx[term] === "string" && ctx[term] !== "")
}

function keyOf(binding: Keybinding): { key: string; when?: string } {
  return typeof binding === "string" ? { key: binding } : binding
}

/** Whether one key string, such as `ctrl+shift+f5`, is the key pressed. */
function matches(spec: string, k: KeyInput): boolean {
  const parts = spec.split("+")
  const name = parts.pop()!
  const has = (mod: string) => parts.includes(mod)
  // Ctrl+I arrives as Tab without the Kitty keyboard protocol.
  if (name === "i" && has("ctrl") && !has("shift") && k.name === "tab" && !k.shift) return true
  return k.name === name && k.ctrl === has("ctrl") && k.shift === has("shift") && (k.meta || k.option) === has("alt")
}

/** The debug command a key runs. `chord` is the first key of a chord
 * pressed before it, such as `ctrl+k`. */
export function debugKeyCommand(k: KeyInput, ctx: ContextKeys, chord: string | null = null): DebugCommand | null {
  for (const command of DEBUG_COMMANDS) {
    for (const binding of command.keys ?? []) {
      const { key, when } = keyOf(binding)
      const steps = key.split(" ")
      const first = steps.length === 2 ? steps[0]! : null
      if (first !== chord || !matches(steps.at(-1)!, k)) continue
      if (evaluateWhen(when, ctx)) return command
    }
  }
  return null
}

/** The first key of a command as VS Code shows it, such as `Ctrl+K Ctrl+I`. */
export function keysLabel(command: DebugCommand): string | undefined {
  const first = command.keys?.[0]
  if (!first) return undefined
  const word = (s: string) => (s.length <= 3 && /^f\d+$/.test(s) ? s.toUpperCase() : s[0]!.toUpperCase() + s.slice(1))
  return keyOf(first)
    .key.split(" ")
    .map((step) => step.split("+").map(word).join("+"))
    .join(" ")
}
