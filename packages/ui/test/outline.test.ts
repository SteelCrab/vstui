import { describe, expect, test } from "bun:test"
import type { SymbolItem } from "@vstui/protocol"
import type { KeyInput } from "../src/keymap"
import { OutlineModel } from "../src/outline"
import { cleanSymbols, MAX_SYMBOLS, symbolPath, symbolTree } from "../src/symbols"

const sym = (name: string, kind: number, depth: number, startLine: number, endLine: number): SymbolItem => ({
  name,
  kind,
  depth,
  line: startLine,
  start: 0,
  end: name.length,
  startLine,
  endLine,
})

const key = (name: string, sequence = ""): KeyInput => ({ name, sequence, ctrl: false, shift: false, meta: false, option: false })

/** struct Zeta { b, a } at 0-4, fn alpha at 6-8, enum Mid at 10-12. */
function model(): OutlineModel {
  const m = new OutlineModel()
  const items = [sym("Zeta", 23, 0, 0, 4), sym("b", 8, 1, 1, 1), sym("a", 8, 1, 2, 2), sym("alpha", 12, 0, 6, 8), sym("Mid", 10, 0, 10, 12)]
  m.setSymbols(1, symbolTree(items))
  return m
}

const names = (m: OutlineModel) => m.rows().map((r) => `${"  ".repeat(r.depth)}${r.node.item.name}`)

describe("OutlineModel", () => {
  test("by position, nested, all open", () => {
    expect(names(model())).toEqual(["Zeta", "  b", "  a", "alpha", "Mid"])
  })

  test("sorts by name and by kind (VS Code's category), at each level", () => {
    const m = model()
    m.setSort("name")
    expect(names(m)).toEqual(["alpha", "Mid", "Zeta", "  a", "  b"])
    m.setSort("kind")
    // Enum (10), Function (12), Struct (23); fields by name.
    expect(names(m)).toEqual(["Mid", "alpha", "Zeta", "  a", "  b"])
  })

  test("filter on type keeps matches and the symbols that hold them, and selects the first match", () => {
    const m = model()
    m.key(key("a", "a"))
    expect(m.filter).toBe("a")
    expect(names(m)).toEqual(["Zeta", "  a", "alpha"])
    expect(m.current()?.name).toBe("Zeta")
    m.key(key("l", "l"))
    expect(names(m)).toEqual(["alpha"])
    expect(m.rows()[0]!.matches).toEqual([0, 1])
    m.key(key("backspace"))
    m.key(key("backspace"))
    expect(m.filter).toBe("")
    m.key(key("q", "q"))
    expect(m.rows()).toEqual([])
    expect(m.key(key("escape"))).toBeNull()
    expect(m.filter).toBe("")
    expect(m.key(key("escape"))).toEqual({ kind: "leave" })
  })

  test("without filter on type, typing does nothing", () => {
    const m = model()
    m.filterOnType = false
    m.key(key("a", "a"))
    expect(m.filter).toBe("")
  })

  test("collapse all, then follow cursor opens what holds the cursor and selects it", () => {
    const m = model()
    m.collapseAll()
    expect(names(m)).toEqual(["Zeta", "alpha", "Mid"])
    expect(m.allCollapsed()).toBe(true)
    m.reveal(2)
    expect(names(m)).toEqual(["Zeta", "  b", "  a", "alpha", "Mid"])
    expect(m.current()?.name).toBe("a")
  })

  test("left and right close and open a symbol; enter reveals the selected row", () => {
    const m = model()
    m.key(key("left"))
    expect(names(m)).toEqual(["Zeta", "alpha", "Mid"])
    m.key(key("right"))
    m.key(key("down"))
    expect(m.current()?.name).toBe("b")
    m.key(key("left"))
    expect(m.current()?.name).toBe("Zeta")
    expect(m.key(key("return"))).toEqual({ kind: "reveal", row: 0, focus: true })
  })

  test("new symbols of the same buffer keep what is collapsed and selected", () => {
    const m = model()
    m.key(key("left"))
    m.select(1)
    m.setSymbols(1, symbolTree([sym("Zeta", 23, 0, 0, 4), sym("b", 8, 1, 1, 1), sym("alpha", 12, 0, 6, 9)]))
    expect(names(m)).toEqual(["Zeta", "alpha"])
    expect(m.current()?.name).toBe("alpha")
  })
})

describe("symbols", () => {
  test("a symbol path is the symbols whose whole ranges hold the line", () => {
    const roots = symbolTree([sym("Zeta", 23, 0, 0, 4), sym("b", 8, 1, 1, 1), sym("alpha", 12, 0, 6, 8)])
    expect(symbolPath(roots, 1).map((n) => n.item.name)).toEqual(["Zeta", "b"])
    expect(symbolPath(roots, 5)).toEqual([])
  })

  test("symbols from providers are cleaned: control chars, lines, depth and count", () => {
    const bad = { ...sym("a\u001b]0;x\u0007b", 12, 0, 0, 0), line: 99, startLine: -5, endLine: 500 }
    const [clean] = cleanSymbols([bad], 10)
    expect(clean).toMatchObject({ name: "a ]0;x b", line: 9, startLine: 0, endLine: 9 })
    expect(cleanSymbols([sym("deep", 12, 65, 0, 0)], 10)).toEqual([])
    const many = Array.from({ length: MAX_SYMBOLS + 5 }, (_, i) => sym(`s${i}`, 12, 0, 0, 0))
    expect(cleanSymbols(many, 1)).toHaveLength(MAX_SYMBOLS)
  })
})
