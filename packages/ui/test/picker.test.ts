import { describe, expect, test } from "bun:test"
import type { KeyInput } from "../src/keymap"
import { fileItem, filterItems, PickerModel, symbolItem, type PickerItem } from "../src/picker"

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

  test("a leading @ lists the symbols of the editor", () => {
    const p = picker("@ main")
    expect([p.mode, p.query()]).toEqual(["symbols", "main"])
  })

  test("a list of its own, such as references, until it is shown again", () => {
    const p = new PickerModel()
    p.showList("References", items(3))
    expect([p.mode, p.placeholder(), p.items.length]).toEqual(["list", "References", 3])
    p.input.set("2")
    expect(p.filterList().map((i) => i.id)).toEqual(["2"])
    p.show("")
    expect(p.mode).toBe("files")
  })

  test("a prompt asks for text, such as a terminal's new name", () => {
    const p = new PickerModel()
    p.showPrompt("Enter terminal name", "zsh", "Press Enter to rename the terminal.")
    expect(p.mode).toBe("prompt")
    expect(p.input.text).toBe("zsh")
    expect(p.placeholder()).toBe("Enter terminal name")
    expect(p.hint()).toBe("Press Enter to rename the terminal.")
    expect(p.key(key("x"))).toBe("change")
    expect(p.input.text).toBe("zshx")
    expect(p.key(key("return"))).toBe("accept")
    p.show(">")
    expect(p.mode).toBe("commands")
    expect(p.hint()).toBe("")
  })

  test("the selected item is undefined when there are none", () => {
    expect(picker("", 0).current()).toBeUndefined()
    expect(picker("", 2).current()?.id).toBe("0")
  })
})

describe("filterItems", () => {
  test("keeps the order when the query is empty; else the best match first", () => {
    const list: PickerItem[] = [
      { id: "1", label: "parse_args", labelMatches: [] },
      { id: "2", label: "main", labelMatches: [] },
      { id: "3", label: "Mapping", labelMatches: [] },
    ]
    expect(filterItems("", list).map((i) => i.id)).toEqual(["1", "2", "3"])
    const found = filterItems("ma", list)
    expect(found.map((i) => i.id)).toEqual(["2", "3"])
    expect(found[0]!.labelMatches).toEqual([0, 1])
  })
})

describe("symbolItem", () => {
  test("nested symbols are indented and show their kind and line", () => {
    const item = symbolItem({ name: "run", detail: "fn()", kind: 6, depth: 1, line: 9, start: 4, end: 7 }, 3)
    expect(item).toEqual({ id: "3", label: "  run", labelMatches: [], detail: "method · fn() · 10", detailMatches: [] })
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
