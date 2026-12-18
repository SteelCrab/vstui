import { afterEach, describe, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { KeyInput } from "../src/keymap"
import { fileItem, filterItems, PICKER_WIDTH, PickerModel, PickerView, symbolItem, type PickerItem } from "../src/picker"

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
    const item = symbolItem({ name: "run", detail: "fn()", kind: 6, depth: 1, line: 9, start: 4, end: 7, startLine: 9, endLine: 12 }, 3)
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

describe("PickerModel for extensions", () => {
  test("a list of choices filters by its whole query and gives back the original index", () => {
    const p = new PickerModel()
    p.showChoices({ title: "Pick one", placeholder: null, items: [{ label: "apple" }, { label: "", separator: true }, { label: "banana", description: "yellow" }], canPickMany: false })
    expect(p.mode).toBe("custom")
    expect(p.items.map((i) => i.label)).toEqual(["apple", "banana"])
    p.key(key("b"))
    p.filterChoices()
    expect(p.items.map((i) => i.id)).toEqual(["2"])
    expect(p.answer()).toEqual([2])
  })

  test("many: Space checks items and Enter gives the checked ones", () => {
    const p = new PickerModel()
    p.showChoices({ title: null, placeholder: null, items: [{ label: "a" }, { label: "b", picked: true }, { label: "c" }], canPickMany: true })
    expect(p.items.map((i) => i.label)).toEqual(["☐ a", "☑ b", "☐ c"])
    expect(p.key(key("space", { sequence: " " }))).toBe("change")
    expect(p.items[0]!.label).toBe("☑ a")
    expect(p.answer()).toEqual([0, 1])
  })

  test("an input box gives its text; a password shows dots", () => {
    const p = new PickerModel()
    p.showInput({ title: null, prompt: "Name", placeholder: null, value: "ab", password: true, message: "too short" })
    expect(p.mode).toBe("custom")
    expect(p.items.map((i) => i.label)).toEqual(["too short"])
    p.key(key("c"))
    expect(p.answer()).toBe("abc")
    expect(p.shownText()).toBe("•••")
  })
})

describe("PickerModel prompts", () => {
  const hosts: PickerItem[] = ["alpha", "beta", "gamma"].map((h) => ({ id: h, label: h, labelMatches: [] }))
  const typedHost = (text: string): PickerItem | null => (text ? { id: text, label: text, labelMatches: [], detail: "new host" } : null)

  test("a prompt shows its placeholder and its own items, not files or commands", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "Select a host", items: hosts })
    expect(p.open).toBe(true)
    expect(p.mode).toBe("prompt")
    expect(p.placeholder()).toBe("Select a host")
    expect(p.promptItems().map((i) => i.id)).toEqual(["alpha", "beta", "gamma"])
    // A leading > is text here, not the command palette.
    p.input.set(">x")
    expect(p.mode).toBe("prompt")
  })

  test("typing filters the items and marks the matched chars", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "", items: hosts })
    p.input.set("bt")
    expect(p.promptItems()).toEqual([{ id: "beta", label: "beta", labelMatches: [0, 2] }])
  })

  test("a typed item comes after matching items, first when none match, never as a repeat", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "", items: hosts, typed: typedHost })
    expect(p.promptItems().map((i) => i.id)).toEqual(["alpha", "beta", "gamma"])
    p.input.set("me@box")
    expect(p.promptItems().map((i) => i.id)).toEqual(["me@box"])
    p.input.set("alp")
    expect(p.promptItems().map((i) => i.id)).toEqual(["alpha", "alp"])
    p.input.set("alpha")
    expect(p.promptItems().map((i) => i.id)).toEqual(["alpha"])
  })

  test("a prompt can put the typed item first, as an input box does", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "", items: hosts, typed: typedHost, typedFirst: true })
    p.input.set("a")
    expect(p.promptItems()[0]!.id).toBe("a")
  })

  test("a prompt can start with text; showing quick open drops the prompt", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "Folder", items: [], typed: typedHost }, "/srv")
    expect(p.query()).toBe("/srv")
    expect(p.promptItems().map((i) => i.id)).toEqual(["/srv"])
    p.show(">")
    expect(p.mode).toBe("commands")
    expect(p.prompt).toBeNull()
    expect(p.placeholder()).toBe("Go to file. Type > for commands, @ for symbols.")
  })

  test("a prompt can start on a chosen item", () => {
    const p = new PickerModel()
    p.ask({ placeholder: "", items: hosts, selected: "gamma" })
    expect(p.current()?.id).toBe("gamma")
    p.ask({ placeholder: "", items: hosts, selected: "none" })
    expect(p.current()?.id).toBe("alpha")
  })

  test("a prompt can match the detail too", () => {
    const rows: PickerItem[] = [
      { id: "1", label: "Go to File", labelMatches: [], detail: "workbench.action.quickOpen  Default" },
      { id: "2", label: "Find", labelMatches: [], detail: "actions.find  Default" },
    ]
    const p = new PickerModel()
    p.ask({ placeholder: "", items: rows, searchDetail: true })
    p.input.set("quickopen")
    expect(p.promptItems().map((i) => [i.id, i.labelMatches, i.detailMatches?.length])).toEqual([["1", [], 9]])
    p.input.set("find")
    // A match in the label comes before one in the detail.
    expect(p.promptItems()[0]!.id).toBe("2")
    p.ask({ placeholder: "", items: rows })
    p.input.set("quickopen")
    expect(p.promptItems()).toEqual([])
  })

  test("the shortcuts can be searched by key, in either case", () => {
    const rows: PickerItem[] = [
      { id: "1", label: "Show All Commands", labelMatches: [], detail: "workbench.action.showCommands  Default", keys: "Ctrl+Shift+P" },
      { id: "2", label: "Go to File", labelMatches: [], detail: "workbench.action.quickOpen  Default", keys: "Ctrl+P" },
      { id: "3", label: "View: Next Editor", labelMatches: [], detail: "workbench.action.nextEditor  Default", keys: "Ctrl+PageDown" },
      { id: "4", label: "Color Theme", labelMatches: [], detail: "workbench.action.selectTheme  Default", keys: "Ctrl+K Ctrl+T" },
    ]
    const p = new PickerModel()
    p.ask({ placeholder: "", items: rows, searchDetail: true })
    for (const query of ["ctrl+p", "Ctrl+P", " CTRL+P "]) {
      p.input.set(query)
      expect(p.promptItems()[0]?.id, query).toBe("2")
    }
    p.input.set("ctrl+k ctrl+t")
    expect(p.promptItems().map((i) => i.id)).toEqual(["4"])
  })
})

describe("PickerView", () => {
  let t: TestRendererSetup | null = null
  afterEach(() => {
    t?.renderer.destroy()
    t = null
  })

  test("a group's label ends the row of its first item, after the keys", async () => {
    t = await createTestRenderer({ width: PICKER_WIDTH, height: 8 })
    const model = new PickerModel()
    model.show(">")
    model.setItems([
      { id: "1", label: "File: Save", labelMatches: [], keys: "Ctrl+S", group: "recently used" },
      { id: "2", label: "Go to File", labelMatches: [], keys: "Ctrl+P" },
      { id: "3", label: "Show All Commands", labelMatches: [], group: "other commands" },
    ])
    model.open = true
    const view = new PickerView(t.renderer, model, { accept: () => {} })
    view.visible = true
    view.height = view.rows()
    t.renderer.root.add(view)
    await t.renderOnce()
    const rows = t.captureCharFrame().split("\n")
    expect(rows[2]).toMatch(/File: Save +Ctrl\+S  recently used  $/)
    expect(rows[3]).toMatch(/Go to File +Ctrl\+P  $/)
    expect(rows[4]).toMatch(/Show All Commands +other commands  $/)
  })
})
