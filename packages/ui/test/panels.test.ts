import { describe, expect, test } from "bun:test"
import { activityItemAt, iconSet } from "../src/panels"

describe("activityItemAt", () => {
  const cases: [number, number, string | null][] = [
    [0, 24, "explorer"],
    [2, 24, "explorer"],
    [3, 24, "search"],
    [5, 24, "search"],
    [6, 24, "scm"],
    [9, 24, "agents"],
    [12, 24, "remote"],
    [15, 24, "extensions"],
    [17, 24, "extensions"],
    [18, 24, null],
    [20, 24, null],
    [21, 24, "settings"],
    [23, 24, "settings"],
    [0, 9, "explorer"],
    [3, 9, "search"],
    [6, 9, "settings"],
    [8, 9, "settings"],
    [0, 2, null],
    [-1, 24, null],
    [24, 24, null],
  ]
  for (const [row, height, want] of cases) {
    test(`row ${row} of ${height}`, () => expect(activityItemAt(row, height)).toBe(want as never))
  }
})

describe("iconSet", () => {
  test("codicons by default", () => {
    const icons = iconSet(undefined)
    expect(icons.explorer).toBe("")
    expect(icons.search).toBe("")
    expect(icons.scm).toBe("")
    expect(icons.agents).toBe("")
    expect(icons.remote).toBe("")
    expect(icons.extensions).toBe("")
    expect(icons.settings).toBe("")
  })

  test("plain symbols for terminals without a Nerd Font", () => {
    expect(Object.values(iconSet("unicode"))).toEqual(["▤", "⌕", "⑂", "✦", "⇄", "⊞", "⚙"])
  })
})
