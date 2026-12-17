import { describe, expect, test } from "bun:test"
import type { KeyInput } from "../src/keymap"
import { LineInput } from "../src/line-input"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function typed(...keys: KeyInput[]): LineInput {
  const input = new LineInput()
  for (const k of keys) input.key(k)
  return input
}

describe("LineInput", () => {
  test("typing inserts at the cursor", () => {
    const input = typed(key("a"), key("b"), key("left"), key("x"))
    expect([input.text, input.cursor]).toEqual(["axb", 2])
  })

  test("space inserts a space", () => {
    expect(typed(key("a"), key("space", { sequence: " " }), key("b")).text).toBe("a b")
  })

  test("backspace and delete", () => {
    const input = typed(key("a"), key("b"), key("c"), key("left"), key("backspace"), key("delete"))
    expect([input.text, input.cursor]).toEqual(["a", 1])
  })

  test("home and end", () => {
    const input = typed(key("a"), key("b"), key("home"), key("x"), key("end"), key("y"))
    expect(input.text).toBe("xaby")
  })

  test("korean chars move and delete as one char", () => {
    const input = new LineInput()
    input.insert("한글")
    input.key(key("left"))
    input.key(key("backspace"))
    expect([input.text, input.cursor]).toEqual(["글", 0])
  })

  test("control keys are not typed", () => {
    const input = new LineInput()
    expect(input.key(key("s", { ctrl: true }))).toBe(false)
    expect(input.key(key("f5", { sequence: "\u001b[15~" }))).toBe(false)
    expect(input.text).toBe("")
  })

  test("set puts the cursor at the end", () => {
    const input = new LineInput()
    input.set("abc")
    expect(input.cursor).toBe(3)
  })

  test("view shows the end of a long text with the cursor", () => {
    const input = new LineInput()
    input.set("abcdefghij")
    expect(input.view(5)).toEqual({ text: "ghij", cursor: 4 })
    input.key(key("home"))
    expect(input.view(5)).toEqual({ text: "abcde", cursor: 0 })
  })

  test("view counts wide chars as two cells", () => {
    const input = new LineInput()
    input.set("한글한글")
    expect(input.view(5)).toEqual({ text: "한글", cursor: 4 })
  })

  test("a selection: typing replaces it, Backspace removes it, a move ends it", () => {
    const input = new LineInput()
    input.set(">toggle side")
    input.selectFrom(1)
    expect(input.selection()).toEqual({ start: 1, end: 12 })
    input.key(key("x"))
    expect([input.text, input.cursor, input.selection()]).toEqual([">x", 2, null])
    input.set(">abc")
    input.selectFrom(1)
    input.key(key("backspace"))
    expect([input.text, input.selection()]).toEqual([">", null])
    input.set(">abc")
    input.selectFrom(1)
    input.key(key("left"))
    expect([input.text, input.cursor, input.selection()]).toEqual([">abc", 1, null])
    input.selectFrom(1)
    input.key(key("right"))
    expect([input.cursor, input.selection()]).toEqual([4, null])
    input.selectFrom(1)
    input.insert("pasted")
    expect(input.text).toBe(">pasted")
    // A key that is no edit keeps it; set drops it.
    input.selectFrom(0)
    input.key(key("s", { ctrl: true }))
    expect(input.selection()).toEqual({ start: 0, end: 7 })
    input.set("new")
    expect(input.selection()).toBeNull()
  })

  test("view gives the selection's cells", () => {
    const input = new LineInput()
    input.set(">한글")
    input.selectFrom(1)
    expect(input.view(10)).toEqual({ text: ">한글", cursor: 5, selection: { start: 1, end: 5 } })
    input.set(">abcdefghij")
    input.selectFrom(1)
    expect(input.view(5)).toEqual({ text: "ghij", cursor: 4, selection: { start: 0, end: 4 } })
    input.set("abc")
    expect(input.view(5)).toEqual({ text: "abc", cursor: 3 })
  })
})
