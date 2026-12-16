import { describe, expect, test } from "bun:test"
import {
  chordAction,
  editorAction,
  explorerAction,
  globalAction,
  terminalKeeps,
  type GlobalAction,
  type KeyInput,
  type LanguageCommand,
} from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

describe("editor keys", () => {
  const cases: [string, KeyInput, unknown][] = [
    ["letter", key("a"), { kind: "command", command: { type: "insert", text: "a" } }],
    ["shifted letter", key("a", { shift: true, sequence: "A" }), { kind: "command", command: { type: "insert", text: "A" } }],
    ["hangul", key("한", { sequence: "한" }), { kind: "command", command: { type: "insert", text: "한" } }],
    ["space", key("space", { sequence: " " }), { kind: "command", command: { type: "insert", text: " " } }],
    ["enter", key("return", { sequence: "\r" }), { kind: "command", command: { type: "newline" } }],
    ["backspace", key("backspace", { sequence: "\b" }), { kind: "command", command: { type: "backspace" } }],
    ["delete", key("delete"), { kind: "command", command: { type: "deleteForward" } }],
    ["tab", key("tab", { sequence: "\t" }), { kind: "command", command: { type: "tab" } }],
    ["left", key("left"), { kind: "command", command: { type: "move", motion: "left", extend: false } }],
    ["shift right", key("right", { shift: true }), { kind: "command", command: { type: "move", motion: "right", extend: true } }],
    ["option left", key("left", { option: true }), { kind: "command", command: { type: "move", motion: "wordLeft", extend: false } }],
    ["meta right", key("right", { meta: true }), { kind: "command", command: { type: "move", motion: "wordRight", extend: false } }],
    ["ctrl left", key("left", { ctrl: true }), { kind: "command", command: { type: "move", motion: "wordLeft", extend: false } }],
    ["esc b (macOS option+left)", key("b", { meta: true }), { kind: "command", command: { type: "move", motion: "wordLeft", extend: false } }],
    ["home", key("home"), { kind: "command", command: { type: "move", motion: "lineStart", extend: false } }],
    ["shift end", key("end", { shift: true }), { kind: "command", command: { type: "move", motion: "lineEnd", extend: true } }],
    ["ctrl home", key("home", { ctrl: true }), { kind: "command", command: { type: "move", motion: "docStart", extend: false } }],
    ["page down", key("pagedown"), { kind: "command", command: { type: "move", motion: "pageDown", extend: false } }],
    ["undo", key("z", { ctrl: true }), { kind: "command", command: { type: "undo" } }],
    ["redo", key("y", { ctrl: true }), { kind: "command", command: { type: "redo" } }],
    ["redo with shift", key("z", { ctrl: true, shift: true }), { kind: "command", command: { type: "redo" } }],
    ["select all", key("a", { ctrl: true }), { kind: "command", command: { type: "selectAll" } }],
    ["escape", key("escape"), { kind: "command", command: { type: "collapseCursors" } }],
    ["add cursor below", key("down", { ctrl: true, option: true }), { kind: "command", command: { type: "addCursorBelow" } }],
    ["add cursor above", key("up", { ctrl: true, meta: true }), { kind: "command", command: { type: "addCursorAbove" } }],
    ["copy", key("c", { ctrl: true }), { kind: "copy", cut: false }],
    ["cut", key("x", { ctrl: true }), { kind: "copy", cut: true }],
    ["paste", key("v", { ctrl: true }), { kind: "paste" }],
    ["unbound ctrl key", key("j", { ctrl: true }), null],
    ["function key", key("f5", { sequence: "\u001b[15~" }), null],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(editorAction(input)).toEqual(want as never))
  }
})

describe("global keys", () => {
  const cases: [string, KeyInput, unknown][] = [
    ["save", key("s", { ctrl: true }), { kind: "save" }],
    ["close tab", key("w", { ctrl: true }), { kind: "closeTab" }],
    ["quit", key("q", { ctrl: true }), { kind: "quit" }],
    ["ctrl+c is not quit", key("c", { ctrl: true }), null],
    ["toggle sidebar", key("b", { ctrl: true }), { kind: "toggleSidebar" }],
    ["focus explorer", key("e", { ctrl: true }), { kind: "toggleFocus" }],
    ["next tab", key("pagedown", { ctrl: true }), { kind: "nextTab" }],
    ["previous tab", key("pageup", { ctrl: true }), { kind: "prevTab" }],
    ["find", key("f", { ctrl: true }), { kind: "find" }],
    ["show search", key("f", { ctrl: true, shift: true }), { kind: "showView", view: "search" }],
    ["show explorer", key("e", { ctrl: true, shift: true }), { kind: "showView", view: "explorer" }],
    ["show source control", key("g", { ctrl: true, shift: true }), { kind: "showView", view: "scm" }],
    ["ctrl+g alone does nothing", key("g", { ctrl: true }), null],
    ["show extensions", key("x", { ctrl: true, shift: true }), { kind: "showView", view: "extensions" }],
    ["ctrl+x is not global (cut)", key("x", { ctrl: true }), null],
    ["open settings", key(",", { ctrl: true }), { kind: "showView", view: "settings" }],
    ["replace", key("h", { ctrl: true }), { kind: "replace" }],
    ["open chat", key("i", { ctrl: true, meta: true }), { kind: "showView", view: "agents" }],
    ["open chat with option", key("i", { ctrl: true, option: true }), { kind: "showView", view: "agents" }],
    ["ctrl+i alone does nothing", key("i", { ctrl: true }), null],
    ["find next", key("f3"), { kind: "findNext" }],
    ["find previous", key("f3", { shift: true }), { kind: "findPrevious" }],
    ["quick open", key("p", { ctrl: true }), { kind: "quickOpen" }],
    ["command palette", key("p", { ctrl: true, shift: true }), { kind: "commandPalette" }],
    ["command palette with F1", key("f1"), { kind: "commandPalette" }],
    ["plain letter is not global", key("s"), null],
    ["toggle terminal", key("`", { ctrl: true }), { kind: "toggleTerminal" }],
    ["new terminal", key("`", { ctrl: true, shift: true }), { kind: "newTerminal" }],
    ["new terminal as ctrl+~", key("~", { ctrl: true, shift: true }), { kind: "newTerminal" }],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(globalAction(input)).toEqual(want as never))
  }
})

describe("explorer keys", () => {
  const cases: [string, KeyInput, unknown][] = [
    ["down", key("down"), { kind: "move", delta: 1 }],
    ["up", key("up"), { kind: "move", delta: -1 }],
    ["page down", key("pagedown"), { kind: "move", delta: 10 }],
    ["enter opens", key("return"), { kind: "activate" }],
    ["right opens", key("right"), { kind: "activate" }],
    ["left collapses", key("left"), { kind: "collapse" }],
    ["escape returns to editor", key("escape"), { kind: "toggleFocus" }],
    ["letters do nothing", key("a"), null],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(explorerAction(input)).toEqual(want as never))
  }
})

describe("language keys", () => {
  const lang = (command: LanguageCommand): GlobalAction => ({ kind: "language", command })
  const cases: [string, KeyInput, unknown][] = [
    ["F12 goes to the definition", key("f12"), lang("definition")],
    ["Shift+F12 finds references", key("f12", { shift: true }), lang("references")],
    ["F2 renames", key("f2"), lang("rename")],
    ["Ctrl+Space suggests", key("space", { ctrl: true }), lang("suggest")],
    ["Shift+Alt+F formats (Kitty)", key("f", { shift: true, meta: true, option: true }), lang("format")],
    ["Ctrl+Shift+O lists symbols (Kitty)", key("o", { ctrl: true, shift: true }), lang("symbols")],
    ["Ctrl+- goes back (Kitty)", key("-", { ctrl: true }), lang("back")],
    ["Ctrl+- goes back (legacy Ctrl+_)", key("_", { ctrl: true }), lang("back")],
    ["Ctrl+Shift+- goes forward (Kitty)", key("-", { ctrl: true, shift: true }), lang("forward")],
    ["Ctrl+J toggles the panel", key("j", { ctrl: true }), { kind: "togglePanel" }],
    // Shift+Enter comes as a line feed in some terminals; it must not toggle the panel.
    ["a line feed does nothing (Shift+Enter in some terminals)", key("linefeed"), null],
    ["Ctrl+Shift+M shows problems (Kitty)", key("m", { ctrl: true, shift: true }), { kind: "toggleProblems" }],
    ["Ctrl+K starts a chord", key("k", { ctrl: true }), { kind: "chord" }],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(globalAction(input)).toEqual(want as never))
  }

  test("Ctrl+K Ctrl+I shows the hover; Ctrl+I may come as Tab", () => {
    expect(chordAction(key("i", { ctrl: true }))).toEqual(lang("hover"))
    expect(chordAction(key("tab"))).toEqual(lang("hover"))
    expect(chordAction(key("x"))).toBeNull()
  })
})

describe("keys a focused terminal keeps", () => {
  const cases: [string, KeyInput, boolean][] = [
    ["toggle terminal", key("`", { ctrl: true }), true],
    ["new terminal", key("`", { ctrl: true, shift: true }), true],
    ["palette with F1", key("f1"), true],
    ["palette with ctrl+shift+p", key("p", { ctrl: true, shift: true }), true],
    ["toggle panel", key("j", { ctrl: true }), true],
    ["quit", key("q", { ctrl: true }), true],
    ["ctrl+p goes to the shell", key("p", { ctrl: true }), false],
    ["ctrl+c goes to the shell", key("c", { ctrl: true }), false],
    ["ctrl+w goes to the shell", key("w", { ctrl: true }), false],
    ["f12 goes to the program", key("f12"), false],
    ["ctrl+k goes to the shell", key("k", { ctrl: true }), false],
  ]
  for (const [name, input, kept] of cases) {
    test(name, () => expect(terminalKeeps(globalAction(input))).toBe(kept))
  }
})
