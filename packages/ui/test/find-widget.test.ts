import { describe, expect, test } from "bun:test"
import { FindModel } from "../src/find-widget"
import type { KeyInput } from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function model(replaceMode = false): FindModel {
  const m = new FindModel()
  m.show(replaceMode)
  return m
}

describe("FindModel keys", () => {
  const cases: [string, KeyInput, unknown][] = [
    ["enter finds next", key("return"), "next"],
    ["shift+enter finds previous", key("return", { shift: true }), "previous"],
    ["down finds next", key("down"), "next"],
    ["up finds previous", key("up"), "previous"],
    ["alt+enter selects all matches", key("return", { meta: true }), "selectAll"],
    ["escape closes", key("escape"), "close"],
    ["left only moves", key("left"), null],
  ]
  for (const [name, input, want] of cases) {
    test(name, () => expect(model().key(input)).toBe(want as never))
  }

  test("typing edits the query and searches", () => {
    const m = model()
    expect(m.key(key("a"))).toBe("search")
    expect(m.query()).toEqual({ text: "a", regex: false, caseSensitive: false, wholeWord: false })
  })

  test("alt+c, alt+r and alt+w toggle options and search", () => {
    const m = model()
    expect(m.key(key("c", { meta: true }))).toBe("search")
    expect(m.key(key("r", { meta: true }))).toBe("search")
    expect(m.key(key("w", { option: true }))).toBe("search")
    expect(m.query()).toEqual({ text: "", regex: true, caseSensitive: true, wholeWord: true })
  })

  test("tab moves between fields only in replace mode", () => {
    const find = model()
    find.key(key("tab"))
    expect(find.field).toBe("find")
    const replace = model(true)
    replace.key(key("tab"))
    expect(replace.field).toBe("replace")
    replace.key(key("tab"))
    expect(replace.field).toBe("find")
  })

  test("in the replace field enter replaces and alt+enter replaces all", () => {
    const m = model(true)
    m.field = "replace"
    expect(m.key(key("y"))).toBeNull()
    expect(m.replace.text).toBe("y")
    expect(m.key(key("return"))).toBe("replace")
    expect(m.key(key("return", { meta: true }))).toBe("replaceAll")
  })

  test("ctrl+alt+enter replaces all from the find field in replace mode", () => {
    expect(model(true).key(key("return", { ctrl: true, meta: true }))).toBe("replaceAll")
    expect(model(false).key(key("return", { ctrl: true, meta: true }))).toBe("selectAll")
  })

  test("show for replace focuses the replace field when the query is set", () => {
    const m = model()
    m.key(key("a"))
    m.show(true)
    expect([m.replaceMode, m.field]).toEqual([true, "replace"])
    const empty = model(true)
    expect(empty.field).toBe("find")
  })

  test("show for find keeps the query and leaves replace mode", () => {
    const m = model(true)
    m.key(key("a"))
    m.show(false)
    expect([m.open, m.replaceMode, m.field, m.find.text]).toEqual([true, false, "find", "a"])
  })
})
