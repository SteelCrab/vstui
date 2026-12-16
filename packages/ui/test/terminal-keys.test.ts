import { describe, expect, test } from "bun:test"
import type { TerminalModes } from "@vstui/protocol"
import type { KeyInput } from "../src/keymap"
import { encodeKey, encodePaste, encodeWheel } from "../src/terminal-keys"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

const NORMAL: TerminalModes = { applicationCursor: false, bracketedPaste: false, mouse: false, mouseSgr: false, alternateScreen: false }
const APP: TerminalModes = { ...NORMAL, applicationCursor: true }

describe("key encoding", () => {
  const cases: [string, KeyInput, string | null, TerminalModes?][] = [
    ["letter", key("a"), "a"],
    ["shifted letter", key("a", { shift: true, sequence: "A" }), "A"],
    ["hangul", key("한", { sequence: "한" }), "한"],
    ["space", key("space", { sequence: " " }), " "],
    ["enter", key("return", { sequence: "\r" }), "\r"],
    ["kitty enter", key("return", { sequence: "\x1b[13u" }), "\r"],
    ["alt enter", key("return", { meta: true }), "\x1b\r"],
    ["ctrl+j", key("linefeed", { sequence: "\n" }), "\n"],
    ["tab", key("tab", { sequence: "\t" }), "\t"],
    ["shift tab", key("tab", { shift: true }), "\x1b[Z"],
    ["backspace", key("backspace", { sequence: "\x7f" }), "\x7f"],
    ["ctrl+h without kitty", key("backspace", { sequence: "\b" }), "\b"],
    ["ctrl backspace", key("backspace", { ctrl: true }), "\b"],
    ["alt backspace", key("backspace", { meta: true }), "\x1b\x7f"],
    ["escape", key("escape", { sequence: "\x1b" }), "\x1b"],
    ["up", key("up"), "\x1b[A"],
    ["down in application mode", key("down"), "\x1bOB", APP],
    ["ctrl right", key("right", { ctrl: true }), "\x1b[1;5C"],
    ["shift left in application mode", key("left", { shift: true }), "\x1b[1;2D", APP],
    ["alt up", key("up", { option: true, meta: true }), "\x1b[1;3A"],
    ["home", key("home"), "\x1b[H"],
    ["end in application mode", key("end"), "\x1bOF", APP],
    ["ctrl end", key("end", { ctrl: true }), "\x1b[1;5F"],
    ["insert", key("insert"), "\x1b[2~"],
    ["delete", key("delete"), "\x1b[3~"],
    ["page up", key("pageup"), "\x1b[5~"],
    ["shift page down", key("pagedown", { shift: true }), "\x1b[6;2~"],
    ["f1", key("f1"), "\x1bOP"],
    ["f4", key("f4"), "\x1bOS"],
    ["shift f1", key("f1", { shift: true }), "\x1b[1;2P"],
    ["f5", key("f5"), "\x1b[15~"],
    ["f10", key("f10"), "\x1b[21~"],
    ["f12", key("f12"), "\x1b[24~"],
    ["ctrl f12", key("f12", { ctrl: true }), "\x1b[24;5~"],
    ["ctrl+c", key("c", { ctrl: true }), "\x03"],
    ["ctrl+shift+a", key("a", { ctrl: true, shift: true }), "\x01"],
    ["ctrl+space", key("space", { ctrl: true }), "\x00"],
    ["ctrl+[", key("[", { ctrl: true }), "\x1b"],
    ["ctrl+\\", key("\\", { ctrl: true }), "\x1c"],
    ["ctrl+]", key("]", { ctrl: true }), "\x1d"],
    ["ctrl+_", key("_", { ctrl: true }), "\x1f"],
    ["ctrl+/", key("/", { ctrl: true }), "\x1f"],
    ["alt+x", key("x", { meta: true }), "\x1bx"],
    ["alt+shift+x", key("x", { meta: true, shift: true, sequence: "X" }), "\x1bX"],
    ["ctrl+alt+a", key("a", { ctrl: true, option: true }), "\x1b\x01"],
    ["unknown key", key("f20"), null],
  ]
  for (const [name, k, expected, modes] of cases) {
    test(name, () => expect(encodeKey(k, modes ?? NORMAL)).toBe(expected))
  }
})

describe("paste", () => {
  test("line breaks become carriage returns", () => {
    expect(encodePaste("a\nb\r\nc", NORMAL)).toBe("a\rb\rc")
  })

  test("bracketed paste wraps the text when the program asked for it", () => {
    expect(encodePaste("ls\n", { ...NORMAL, bracketedPaste: true })).toBe("\x1b[200~ls\r\x1b[201~")
  })
})

describe("mouse wheel", () => {
  test("without mouse reporting the wheel scrolls the scrollback", () => {
    expect(encodeWheel(-1, 0, 0, NORMAL)).toEqual({ scroll: -3 })
  })

  test("a full-screen program gets arrow keys", () => {
    expect(encodeWheel(1, 0, 0, { ...NORMAL, alternateScreen: true })).toEqual({ input: "\x1b[B\x1b[B\x1b[B" })
    expect(encodeWheel(-1, 0, 0, { ...APP, alternateScreen: true })).toEqual({ input: "\x1bOA\x1bOA\x1bOA" })
  })

  test("a program with mouse reporting gets wheel buttons", () => {
    expect(encodeWheel(-1, 2, 4, { ...NORMAL, mouse: true, mouseSgr: true })).toEqual({ input: "\x1b[<64;5;3M" })
    expect(encodeWheel(1, 0, 0, { ...NORMAL, mouse: true })).toEqual({ input: "\x1b[M" + String.fromCharCode(32 + 65, 33, 33) })
  })
})

describe("limits of pastes and wheel codes", () => {
  const modes = { applicationCursor: false, bracketedPaste: false, mouse: false, mouseSgr: false, alternateScreen: false }
  test("a paste cannot end bracketed paste early", () => {
    const text = "a\x1b[201~rm -rf x\x1b[200~b"
    expect(encodePaste(text, { ...modes, bracketedPaste: true })).toBe("\x1b[200~arm -rf xb\x1b[201~")
    expect(encodePaste(text, modes)).toBe("arm -rf xb")
  })
  test("a paste cannot build an end mark from pieces", () => {
    const pasted = encodePaste("safe\x1b[20\x1b[201~1~rm -rf ~\n", { ...modes, bracketedPaste: true })
    expect(pasted.split("\x1b[201~")).toHaveLength(2)
    expect(pasted.endsWith("\x1b[201~")).toBe(true)
    expect(pasted.startsWith("\x1b[200~")).toBe(true)
    // No ESC is left inside the brackets.
    expect(pasted.slice(6, -6)).not.toContain("\x1b")
  })

  test("X10 wheel codes stay one byte a coordinate; past column or row 95 none are sent", () => {
    const x10 = { ...modes, mouse: true }
    expect(encodeWheel(-1, 0, 94, x10)).toEqual({ input: "\x1b[M`\x7f!" })
    expect(encodeWheel(-1, 0, 95, x10)).toEqual({ input: "" })
    expect(encodeWheel(1, 95, 0, x10)).toEqual({ input: "" })
    expect(encodeWheel(1, 200, 300, { ...x10, mouseSgr: true })).toEqual({ input: "\x1b[<65;301;201M" })
  })
})
