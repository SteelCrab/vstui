import { describe, expect, test } from "bun:test"
import { DebugConsoleModel, MAX_LINES } from "../src/debug-console"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods })
const texts = (m: DebugConsoleModel) => m.lines.map((l) => `${l.category}:${l.text}`)

describe("the debug console", () => {
  test("output is split into lines; a line without its end goes on with the next output", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", "hello\nwor")
    m.append("stdout", "ld\n")
    m.append("stderr", "oops\n")
    m.append("console", "no end")
    expect(texts(m)).toEqual(["stdout:hello", "stdout:world", "stderr:oops", "console:no end"])
    // Another category starts its own line.
    m.append("stdout", "x\r\n")
    expect(texts(m).slice(-2)).toEqual(["console:no end", "stdout:x"])
  })

  test("keeps the last lines only", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", Array.from({ length: MAX_LINES + 5 }, (_, i) => `l${i}\n`).join(""))
    expect(m.lines.length).toBe(MAX_LINES)
    expect(m.lines[0]!.text).toBe("l5")
  })

  test("Enter evaluates the typed expression and echoes it; Up and Down go through the history", () => {
    const m = new DebugConsoleModel()
    for (const ch of "a+1") m.key(key(ch))
    expect(m.key(key("return"))).toEqual({ kind: "evaluate", expression: "a+1" })
    expect(texts(m)).toEqual(["input:> a+1"])
    expect(m.input.text).toBe("")
    for (const ch of "b") m.key(key(ch))
    m.key(key("return"))
    expect(m.key(key("return"))).toBeNull()
    m.key(key("up"))
    expect(m.input.text).toBe("b")
    m.key(key("up"))
    expect(m.input.text).toBe("a+1")
    m.key(key("up"))
    expect(m.input.text).toBe("a+1")
    m.key(key("down"))
    expect(m.input.text).toBe("b")
    m.key(key("down"))
    expect(m.input.text).toBe("")
  })

  test("Escape leaves the console; Ctrl+L clears it", () => {
    const m = new DebugConsoleModel()
    m.append("stdout", "x\n")
    expect(m.key(key("l", { ctrl: true }))).toBeNull()
    expect(m.lines).toEqual([])
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
  })
})
