import { describe, expect, test } from "bun:test"
import { DiffModel, diffText } from "../src/diff-editor"

describe("diff editor", () => {
  const example = {
    kind: "text" as const, original: "a\nb\nc\nd\n", modified: "a\nB\nB2\nc\n",
    hunks: [
      { originalStart: 1, originalCount: 1, modifiedStart: 1, modifiedCount: 2 },
      { originalStart: 3, originalCount: 1, modifiedStart: 4, modifiedCount: 0 },
    ],
  }

  test("pair replacements, pad additions and keep the following equal lines in step", () => {
    const m = new DiffModel(example)
    m.layout(true, 10)
    expect(m.length).toBe(5)
    expect(Array.from({ length: 5 }, (_, i) => [m.row(i).left, m.row(i).right])).toEqual([
      [0, 0], [1, 1], [null, 2], [2, 3], [3, null],
    ])
    expect(m.changes).toEqual([1, 4])
    expect(m.cursor).toBe(1)
    m.jump(-1)
    expect(m.cursor).toBe(4)
    expect(m.target()).toBe(3)
    m.jump(1)
    expect(m.cursor).toBe(1)
  })

  test("inline replacements show removals first and follow the change on resize", () => {
    const m = new DiffModel(example)
    m.layout(false, 3)
    expect(m.length).toBe(6)
    expect(m.row(1).right).toBeNull()
    expect(m.row(2).left).toBeNull()
    expect(m.target()).toBe(1)
    m.jump(1)
    expect(m.cursor).toBe(5)
    expect(m.top).toBe(3)
    m.layout(true, 3)
    expect(m.cursor).toBe(4)
    expect(m.top).toBe(2)
  })

  test("empty files do not acquire a phantom line or a next change", () => {
    const m = new DiffModel({ kind: "text", original: "", modified: "", hunks: [] })
    m.layout(true, 0)
    m.jump(1)
    expect(m.length).toBe(0)
    expect(m.cursor).toBe(0)
    expect(m.target()).toBe(0)
  })

  test("clip wide characters at cell boundaries, expand tabs, strip controls", () => {
    expect(diffText("a\t한b", 0, 7, 4)).toBe("a   한b")
    expect(diffText("a\t한b", 5, 2, 4)).toBe(" b")
    expect(diffText("x한", 0, 2, 4)).toBe("x")
    expect(diffText("x\x1b[2J\x07", 0, 12, 4)).toBe("x [2J ")
  })
})
