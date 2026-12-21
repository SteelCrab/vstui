import { describe, expect, test } from "bun:test"
import { editorAction, explorerAction, type KeyInput } from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

describe("editor keys without a binding", () => {
  const cases: [string, KeyInput, unknown][] = [
    ["letter", key("a"), { kind: "command", command: { type: "insert", text: "a" } }],
    ["shifted letter", key("a", { shift: true, sequence: "A" }), { kind: "command", command: { type: "insert", text: "A" } }],
    ["hangul", key("한", { sequence: "한" }), { kind: "command", command: { type: "insert", text: "한" } }],
    ["space", key("space", { sequence: " " }), { kind: "command", command: { type: "insert", text: " " } }],
    ["enter", key("return", { sequence: "\r" }), { kind: "command", command: { type: "newline" } }],
    // Ctrl+Enter is a command; other modified Enters break the line.
    ["alt+enter", key("return", { meta: true }), { kind: "command", command: { type: "newline" } }],
    ["shift+enter", key("return", { shift: true }), { kind: "command", command: { type: "newline" } }],
    ["unbound ctrl key", key("j", { ctrl: true }), null],
    ["alt letter", key("j", { meta: true, sequence: "j" }), null],
    ["function key", key("f5", { sequence: "\u001b[15~" }), null],
    ["bound keys are commands, not typing", key("backspace", { sequence: "\b" }), null],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(editorAction(input)).toEqual(want as never))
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
    ["home goes to the first row", key("home"), { kind: "move", delta: -Infinity }],
    ["end goes to the last row", key("end"), { kind: "move", delta: Infinity }],
    ["letters find a name", key("a"), { kind: "type", text: "a" }],
    ["shifted letters too", key("a", { shift: true, sequence: "A" }), { kind: "type", text: "A" }],
    ["hangul too", key("한", { sequence: "한" }), { kind: "type", text: "한" }],
    ["space opens", key("space", { sequence: " " }), { kind: "activate" }],
    ["ctrl letters are not typing", key("a", { ctrl: true }), null],
    ["alt letters are not typing", key("a", { meta: true }), null],
    ["function keys are not typing", key("f5", { sequence: "\u001b[15~" }), null],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(explorerAction(input)).toEqual(want as never))
  }
})
