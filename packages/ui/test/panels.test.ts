import { describe, expect, test } from "bun:test"
import { activityItemAt, badgeText, braille, iconSet, statusParts } from "../src/panels"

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

describe("braille", () => {
  const blank = "........"
  test("a full 8×8 bitmap fills every dot", () =>
    expect(braille(Array(8).fill("########"))).toEqual(["⣿⣿⣿⣿", "⣿⣿⣿⣿"]))
  test("the top left dot", () => expect(braille(["#.......", ...Array(7).fill(blank)])).toEqual(["⠁⠀⠀⠀", "⠀⠀⠀⠀"]))
  test("a cell's bottom right dot", () =>
    expect(braille([blank, blank, blank, ".#......", ...Array(4).fill(blank)])).toEqual(["⢀⠀⠀⠀", "⠀⠀⠀⠀"]))
  test("the bottom right dot", () => expect(braille([...Array(7).fill(blank), ".......#"])).toEqual(["⠀⠀⠀⠀", "⠀⠀⠀⢀"]))
})

describe("iconSet", () => {
  const codicons = ["\ueaf0", "\uea6d", "\uea68", "\ueb08", "\ueb39", "\ueae6", "\ueb51"]

  test("icons drawn in dots by default, four cells wide and two rows tall", () => {
    const icons = iconSet(undefined)
    for (const art of Object.values(icons.art!)) {
      expect(art).toHaveLength(2)
      for (const line of art) expect([...line]).toHaveLength(4)
    }
    // The shapes shown and approved.
    expect(icons.art!.scm).toEqual(["⢻⠀⠘⡇", "⣼⠒⠊⠀"])
    expect(icons.art!.settings).toEqual(["⣰⡞⢳⣆", "⠹⢧⡼⠏"])
    // The status bar still takes one-cell icons.
    expect(Object.values(icons.glyph)).toEqual(codicons)
  })

  test("one-cell codicons with nerd", () => {
    expect(iconSet("nerd").art).toBeNull()
    expect(Object.values(iconSet("nerd").glyph)).toEqual(codicons)
  })

  test("plain symbols for terminals without a Nerd Font", () => {
    expect(iconSet("unicode").art).toBeNull()
    expect(Object.values(iconSet("unicode").glyph)).toEqual(["▤", "⌕", "⑂", "✦", "⇄", "⊞", "⚙"])
  })
})

describe("badgeText", () => {
  test("a count up to 99, then 99+, nothing at 0", () => {
    expect([0, 3, 99, 100].map(badgeText)).toEqual(["", "3", "99", "99+"])
  })
})

describe("statusParts", () => {
  // width, workspace, branch, message, right → branch shown, right shown
  const cases: [number, number, number, number, number, boolean, boolean][] = [
    [80, 10, 10, 0, 20, true, true],
    [100, 10, 10, 30, 20, true, true],
    [72, 10, 10, 30, 20, false, true],
    [50, 10, 10, 30, 20, false, false],
    [30, 10, 10, 30, 20, false, false],
    [60, 10, 0, 30, 20, false, false],
  ]
  for (const [w, ws, branch, message, right, wantBranch, wantRight] of cases) {
    test(`${w} cells, message ${message}`, () =>
      expect(statusParts(w, ws, branch, message, right)).toEqual({ branch: wantBranch, right: wantRight }))
  }
})
