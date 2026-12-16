import { describe, expect, test } from "bun:test"
import { fuzzyMatch } from "../src/fuzzy"

describe("fuzzyMatch", () => {
  test("missing chars do not match", () => {
    expect(fuzzyMatch("xyz", "Save")).toBeNull()
  })

  test("empty query matches everything", () => {
    expect(fuzzyMatch("", "Save")).toEqual({ score: 0, indices: [] })
  })

  test("ignores case and reports char indices", () => {
    expect(fuzzyMatch("sv", "Save")?.indices).toEqual([0, 2])
  })

  test("word starts score higher", () => {
    expect(fuzzyMatch("ts", "Toggle Sidebar")!.score).toBeGreaterThan(fuzzyMatch("ts", "Tabs")!.score)
  })

  test("consecutive chars score higher", () => {
    expect(fuzzyMatch("ab", "cabd")!.score).toBeGreaterThan(fuzzyMatch("ab", "cazb")!.score)
  })

  test("prefers a later word start over an early scattered char", () => {
    expect(fuzzyMatch("side", "View: Toggle Sidebar")?.indices).toEqual([13, 14, 15, 16])
  })
})
