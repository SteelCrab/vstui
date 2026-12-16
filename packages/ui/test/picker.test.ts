import { describe, expect, test } from "bun:test"
import type { KeyInput } from "../src/keymap"
import { fileItem, PickerModel, type PickerItem } from "../src/picker"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

const items = (n: number): PickerItem[] =>
  Array.from({ length: n }, (_, i) => ({ id: String(i), label: `item ${i}`, labelMatches: [] }))

function picker(text = "", count = 3): PickerModel {
  const p = new PickerModel()
  p.show(text)
  p.setItems(items(count))
  return p
}

describe("PickerModel", () => {
  test("down and up move the selection and wrap", () => {
    const p = picker()
    expect(p.key(key("down"))).toBeNull()
    expect(p.selected).toBe(1)
    p.key(key("up"))
    p.key(key("up"))
    expect(p.selected).toBe(2)
    p.key(key("down"))
    expect(p.selected).toBe(0)
  })

  test("enter accepts and escape closes", () => {
    expect(picker().key(key("return"))).toBe("accept")
    expect(picker().key(key("escape"))).toBe("close")
  })

  test("typing changes the query and new items reset the selection", () => {
    const p = picker()
    p.key(key("down"))
    expect(p.key(key("a"))).toBe("change")
    p.setItems(items(2))
    expect(p.selected).toBe(0)
  })

  test("a leading > switches to commands", () => {
    expect([picker().mode, picker().query()]).toEqual(["files", ""])
    const p = picker("> undo")
    expect([p.mode, p.query()]).toEqual(["commands", "undo"])
  })

  test("the selected item is undefined when there are none", () => {
    expect(picker("", 0).current()).toBeUndefined()
    expect(picker("", 2).current()?.id).toBe("0")
  })
})

describe("fileItem", () => {
  test("splits the name from its folder and moves the matches", () => {
    expect(fileItem({ path: "src/lib.rs", indices: [0, 4, 5] })).toEqual({
      id: "src/lib.rs",
      label: "lib.rs",
      labelMatches: [0, 1],
      detail: "src",
      detailMatches: [0],
    })
  })

  test("a file at the root has no folder", () => {
    expect(fileItem({ path: "a.rs", indices: [] })).toEqual({ id: "a.rs", label: "a.rs", labelMatches: [], detail: "", detailMatches: [] })
  })

  test("korean names count chars", () => {
    expect(fileItem({ path: "문서/한글.txt", indices: [3, 4] }).labelMatches).toEqual([0, 1])
  })

  test("a decomposed (NFD) name shows composed, and opens by its own path", () => {
    const path = "문서/한글.txt".normalize("NFD")
    const item = fileItem({ path, indices: [3, 4] })
    expect(item.id).toBe(path)
    expect(item.label).toBe("한글.txt")
    expect(item.labelMatches).toEqual([0, 1])
    expect(item.detail).toBe("문서")
  })
})
