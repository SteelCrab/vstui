// Run and Debug commands with VS Code's ids, keys and `when` clauses. They
// join the command registry (commands.ts), so keybindings.json can change
// their keys; the context keys the clauses read come from `debugContextKeys`.

import type { DebugState } from "@vstui/protocol"
import type { CommandSpec } from "./commands"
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

const STOPPED = "debugState == 'stopped'"

/** A registry entry that runs `intent`. */
function debug(id: string, title: string, intent: DebugIntent, keys?: CommandSpec["keys"]): CommandSpec {
  return { id, title, keys, action: { kind: "debug", intent } }
}

export const DEBUG_COMMANDS: CommandSpec[] = [
  debug("workbench.action.debug.start", "Debug: Start Debugging", "start", [{ key: "f5", when: "!inDebugMode" }]),
  debug("workbench.action.debug.selectandstart", "Debug: Select and Start Debugging", "selectAndStart"),
  debug("workbench.action.debug.continue", "Debug: Continue", "continue", [{ key: "f5", when: STOPPED }]),
  debug("workbench.action.debug.pause", "Debug: Pause", "pause", [{ key: "f6", when: "debugState == 'running'" }]),
  debug("workbench.action.debug.stepOver", "Debug: Step Over", "stepOver", [{ key: "f10", when: STOPPED }]),
  debug("workbench.action.debug.stepInto", "Debug: Step Into", "stepInto", [{ key: "f11", when: STOPPED }]),
  debug("workbench.action.debug.stepOut", "Debug: Step Out", "stepOut", [{ key: "shift+f11", when: STOPPED }]),
  debug("workbench.action.debug.restart", "Debug: Restart", "restart", [{ key: "ctrl+shift+f5", when: "inDebugMode" }]),
  debug("workbench.action.debug.stop", "Debug: Stop", "stop", [{ key: "shift+f5", when: "inDebugMode" }]),
  debug("editor.debug.action.toggleBreakpoint", "Debug: Toggle Breakpoint", "toggleBreakpoint", [{ key: "f9", when: "editorTextFocus" }]),
  debug("editor.debug.action.conditionalBreakpoint", "Debug: Add Conditional Breakpoint...", "conditionalBreakpoint"),
  debug("editor.debug.action.addLogPoint", "Debug: Add Logpoint...", "logPoint"),
  debug("workbench.debug.viewlet.action.removeAllBreakpoints", "Debug: Remove All Breakpoints", "removeAllBreakpoints"),
  debug("workbench.debug.viewlet.action.enableAllBreakpoints", "Debug: Enable All Breakpoints", "enableAllBreakpoints"),
  debug("workbench.debug.viewlet.action.disableAllBreakpoints", "Debug: Disable All Breakpoints", "disableAllBreakpoints"),
  debug("editor.debug.action.selectionToWatch", "Debug: Add to Watch", "addToWatch"),
  // Without the Kitty keyboard protocol Ctrl+I arrives as Tab.
  debug("editor.debug.action.showDebugHover", "Debug: Show Hover", "showHover", [
    { key: "ctrl+k ctrl+i", when: "editorTextFocus && inDebugMode" },
    { key: "ctrl+k tab", when: "editorTextFocus && inDebugMode" },
  ]),
  debug("workbench.view.debug", "View: Show Run and Debug", "showView", ["ctrl+shift+d"]),
  debug("workbench.debug.action.toggleRepl", "View: Toggle Debug Console", "toggleRepl", ["ctrl+shift+y"]),
  debug("workbench.action.debug.configure", "Debug: Open launch.json", "configure"),
]

/** Debug commands whose keys a focused terminal keeps, as VS Code's
 * terminal skips the shell for them. */
export const DEBUG_TERMINAL_COMMANDS = [
  "workbench.action.debug.start",
  "workbench.action.debug.continue",
  "workbench.action.debug.pause",
  "workbench.action.debug.stepOver",
  "workbench.action.debug.stepInto",
  "workbench.action.debug.stepOut",
  "workbench.action.debug.restart",
  "workbench.action.debug.stop",
]

/** The debug context keys of `when` clauses, by VS Code's names. */
export function debugContextKeys(state: DebugState, inDebugRepl: boolean): Record<string, unknown> {
  const session = state.session
  return {
    inDebugMode: session !== null,
    debugState: session ? session.state : "inactive",
    debugType: session?.type ?? "",
    breakpointsExist: state.breakpoints.length > 0,
    inDebugRepl,
  }
}
