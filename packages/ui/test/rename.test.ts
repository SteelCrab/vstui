import { expect, test } from "bun:test"
import type { KeyInput } from "../src/keymap"
import { RenameModel } from "../src/rename"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

test("the rename box starts with the name; enter renames only to a new name", () => {
  const m = new RenameModel()
  m.show("foo")
  expect(m.input.text).toBe("foo")
  m.key(key("backspace"))
  expect(m.key(key("x"))).toBeNull()
  expect(m.key(key("return"))).toBe("rename")
  expect([m.open, m.input.text]).toEqual([false, "fox"])
  m.show("foo")
  expect(m.key(key("return"))).toBe("close")
  m.show("foo")
  expect(m.key(key("escape"))).toBe("close")
  expect(m.open).toBe(false)
})
