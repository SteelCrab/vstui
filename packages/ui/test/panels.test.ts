import { describe, expect, test } from "bun:test"
import { activityItemAt, badgeText, hiddenViews, iconSet, statusParts } from "../src/panels"

describe("activityItemAt", () => {
  // The bar is one row shorter than the screen: the status bar is below it.
  const cases: [number, number, string | null][] = [
    // 24 rows: the seven views and the gear fit.
    [0, 24, "explorer"],
    [2, 24, "explorer"],
    [3, 24, "search"],
    [5, 24, "search"],
    [6, 24, "scm"],
    [9, 24, "debug"],
    [12, 24, "agents"],
    [15, 24, "remote"],
    [17, 24, "remote"],
    [18, 24, "extensions"],
    [20, 24, "extensions"],
    [21, 24, "settings"],
    [23, 24, "settings"],
    // 23 rows (an 80×24 screen): the last slot is More, with remote and extensions.
    [12, 23, "agents"],
    [15, 23, "more"],
    [17, 23, "more"],
    [18, 23, null],
    [20, 23, "settings"],
    // 19 rows (a 20-row screen).
    [9, 19, "debug"],
    [12, 19, "more"],
    [16, 19, "settings"],
    [18, 21, "settings"],
    [0, 9, "explorer"],
    [3, 9, "more"],
    [6, 9, "settings"],
    [8, 9, "settings"],
    [0, 2, null],
    [-1, 24, null],
    [24, 24, null],
  ]
  for (const [row, height, want] of cases) {
    test(`row ${row} of ${height}`, () => expect(activityItemAt(row, height)).toBe(want as never))
  }

  test("the views that do not fit are behind More", () => {
    expect(hiddenViews(24)).toEqual([])
    expect(hiddenViews(23)).toEqual(["remote", "extensions"])
    expect(hiddenViews(19)).toEqual(["agents", "remote", "extensions"])
    expect(hiddenViews(9)).toEqual(["search", "scm", "debug", "agents", "remote", "extensions"])
  })
})

describe("iconSet", () => {
  const codicons = ["\ueaf0", "\uea6d", "\uea68", "\ueb91", "\ueb08", "\ueb39", "\ueae6", "\ueb51"]

  test("icon images by default, with codicons where a terminal draws no images", () => {
    expect(iconSet(undefined).images).toBe(true)
    expect(Object.values(iconSet(undefined).glyph)).toEqual(codicons)
  })

  test("one-cell codicons only with nerd", () => {
    expect(iconSet("nerd").images).toBe(false)
    expect(Object.values(iconSet("nerd").glyph)).toEqual(codicons)
  })

  test("plain symbols for terminals without a Nerd Font", () => {
    expect(iconSet("unicode").images).toBe(false)
    expect(Object.values(iconSet("unicode").glyph)).toEqual(["▤", "⌕", "⑂", "▷", "✦", "⇄", "⊞", "⚙"])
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
