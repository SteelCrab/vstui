import { describe, expect, test } from "bun:test"
import type { CompletionEntry } from "@vstui/protocol"
import { CompletionModel, kindLetter } from "../src/completion"
import type { KeyInput } from "../src/keymap"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function entry(label: string, extra: Partial<CompletionEntry> = {}): CompletionEntry {
  return { label, kind: 3, filterText: label, sortText: label, insertText: label, preselect: false, ...extra }
}

function model(items: CompletionEntry[], prefix = "", typed = ""): CompletionModel {
  const m = new CompletionModel()
  m.set(7, { resultId: 1, items, isIncomplete: false, prefix }, typed)
  return m
}

const labels = (m: CompletionModel) => m.shown.map((s) => s.item.label)

describe("CompletionModel", () => {
  test("without a prefix every item shows, by sort text", () => {
    const m = model([entry("b", { sortText: "2" }), entry("a", { sortText: "1" })])
    expect(m.open).toBe(true)
    expect(labels(m)).toEqual(["a", "b"])
  })

  test("the prefix filters fuzzily and sorts the best match first", () => {
    const m = model([entry("format"), entry("for_each"), entry("from_iter"), entry("len")], "fe")
    expect(labels(m)).toEqual(["for_each", "from_iter"])
    expect(m.shown[0]!.matches).toEqual([0, 4])
  })

  test("the filter text decides what matches", () => {
    const m = model([entry("Display", { filterText: "fmt" })], "fm")
    expect(labels(m)).toEqual(["Display"])
  })

  test("text typed while the list was asked for filters it", () => {
    const m = model([entry("foo"), entry("bar")], "", "b")
    expect(labels(m)).toEqual(["bar"])
  })

  test("a preselected item is selected", () => {
    const m = model([entry("a"), entry("b", { preselect: true })])
    expect(m.current()?.label).toBe("b")
  })

  test("typing word chars filters; backspace widens; no match closes", () => {
    const m = model([entry("alpha"), entry("beta")], "")
    expect(m.type("b")).toBe(true)
    expect(labels(m)).toEqual(["beta"])
    expect(m.backspace()).toBe(true)
    expect(labels(m)).toEqual(["alpha", "beta"])
    m.type("z")
    expect(m.open).toBe(false)
  })

  test("backspace past the start of the word closes", () => {
    const m = model([entry("alpha")], "al")
    m.backspace()
    m.backspace()
    expect(m.open).toBe(true)
    m.backspace()
    expect(m.open).toBe(false)
  })

  test("a char that is not a word char closes", () => {
    const m = model([entry("alpha")])
    expect(m.type(".")).toBe(false)
    expect(m.open).toBe(false)
  })

  test("up and down move and wrap; enter and tab accept; escape closes", () => {
    const m = model([entry("a"), entry("b"), entry("c")])
    expect(m.key(key("up"))).toBe("moved")
    expect(m.current()?.label).toBe("c")
    m.key(key("down"))
    expect(m.current()?.label).toBe("a")
    expect(m.key(key("return"))).toBe("accept")
    expect(m.key(key("tab"))).toBe("accept")
    expect(m.key(key("left"))).toBeNull()
    expect(m.key(key("escape"))).toBe("close")
    expect(m.open).toBe(false)
  })

  test("accepting names the item by its index in the server's list", () => {
    const m = model([entry("zeta"), entry("alpha")])
    expect(m.current()?.label).toBe("alpha")
    expect(m.accepted()).toEqual({ bufferId: 7, resultId: 1, index: 1 })
  })

  test("an empty list does not open", () => {
    expect(model([]).open).toBe(false)
  })

  test("kind letters", () => {
    expect([2, 3, 6, 7, 14, 15, 0].map(kindLetter)).toEqual(["m", "f", "v", "C", "k", "s", " "])
  })
})
