import { expect, test } from "bun:test"
import {
  MAX_PANES, dragSplit, dropTab, moveSibling, paneDrop, paneNeighbor, parseSplitTree, placeSplits, removeLeaf, replaceLeaf,
  resizeSplit, splitLeaf, splitTabs, type SplitTree,
} from "../src/split-tree"

const a = { tab: "a" }
const b = { tab: "b" }
const pair = { axis: "row", ratio: 50, first: a, second: b } as const
const nested = splitLeaf(pair, "b", "c", "up")

test("only visible, unique tab ids can be active in a restored tree", () => {
  const ids = new Set(["a", "b", "c", "d"])
  expect(parseSplitTree(nested, ids, "b")).toEqual(nested)
  expect(parseSplitTree(nested, ids, "d")).toBeUndefined()
  expect(parseSplitTree(nested, new Set(["a", "b"]), "a")).toBeUndefined()
  for (const invalid of [
    null, [], "a", {}, { tab: "" }, { tab: "a", command: "no" }, { ...pair, tab: "a" },
    { ...pair, second: a }, { ...pair, second: { ...pair, first: { tab: "c" }, second: a } },
    { ...pair, axis: "vertical" }, { ...pair, second: null },
    ...[19, 80.1, 20.5, 81, NaN, "50"].map(ratio => ({ ...pair, ratio })),
  ]) expect(parseSplitTree(invalid, ids, "a")).toBeUndefined()
  for (const ratio of [20, 80]) {
    const tree = { ...pair, ratio }
    expect(parseSplitTree(tree, ids, "a")).toEqual(tree)
  }
})

test("trees are bounded in leaf count and depth", () => {
  const ids = new Set(Array.from({ length: MAX_PANES + 1 }, (_, i) => String(i)))
  let tree: SplitTree = { tab: "0" }
  for (let i = 1; i < MAX_PANES; i++) tree = splitLeaf(tree, "0", String(i), "right")
  expect(splitTabs(tree)).toHaveLength(MAX_PANES)
  expect(parseSplitTree(tree, ids, "0")).toEqual(tree)
  expect(splitLeaf(tree, "0", String(MAX_PANES), "down")).toBe(tree)
  let left: SplitTree = { tab: "0" }
  let right: SplitTree = { tab: "4" }
  for (let i = 1; i < 4; i++) left = splitLeaf(left, "0", String(i), "down")
  for (let i = 5; i <= MAX_PANES; i++) right = splitLeaf(right, "4", String(i), "down")
  expect(parseSplitTree({ ...pair, first: left, second: right }, ids, "0")).toBeUndefined()
  const cyclic: SplitTree = { ...pair }
  cyclic.first = cyclic
  expect(parseSplitTree(cyclic, ids, "0")).toBeUndefined()
})

test("edits affect the target's immediate parent, preserving sibling sizes and nested branches", () => {
  expect(splitLeaf(a, "a", "b", "left")).toEqual({ ...pair, first: b, second: a })
  expect(splitLeaf(a, "a", "b", "right")).toEqual(pair)
  expect(splitTabs(nested)).toEqual(["a", "c", "b"])
  const sized = resizeSplit(nested, "b", 35)
  const moved = moveSibling(sized, "b", "right")
  expect(moved).toEqual({
    ...pair, second: { axis: "row", ratio: 65, first: b, second: { tab: "c" } },
  })
  expect(moveSibling(moved, "b", "up")).toEqual(sized)
  expect(moveSibling(moved, "b", "right")).toBe(moved)
  expect(splitTabs(moveSibling(moved, "a", "left"))).toEqual(["b", "c", "a"])
  expect(removeLeaf(replaceLeaf(moved, "c", "d"), "d")).toEqual(pair)
  expect(removeLeaf(nested, "a")).toEqual(splitLeaf(b, "b", "c", "up"))
  expect(removeLeaf(a, "a")).toBeUndefined()
  expect(splitTabs(nested)).toEqual(["a", "c", "b"])
})

test("missing targets, repeated tabs and invalid ratios leave the layout unchanged", () => {
  expect(splitLeaf(pair, "x", "c", "right")).toBe(pair)
  expect(splitLeaf(pair, "a", "b", "right")).toBe(pair)
  expect(replaceLeaf(pair, "a", "b")).toBe(pair)
  expect(moveSibling(nested, "x", "left")).toBe(nested)
  expect(removeLeaf(nested, "x")).toBe(nested)
  expect(resizeSplit(pair, "b", 19)).toBe(pair)
  expect(resizeSplit(pair, "a", 80.5)).toBe(pair)
  expect(resizeSplit(pair, "a", 50)).toBe(pair)
})

test("two chats keep the original automatic, explicit and stacked terminal thresholds", () => {
  const auto = splitLeaf(a, "a", "b", "auto")
  const vertical = splitLeaf(a, "a", "b", "down")
  expect(placeSplits(auto, "a", 85, 19).panes).toHaveLength(1)
  expect(placeSplits(auto, "a", 86, 19).dividers).toMatchObject([{ x: 42, y: 0, width: 1, height: 19 }])
  expect(placeSplits(pair, "b", 55, 15, 19).panes).toEqual([{ tab: "b", x: 0, y: 0, width: 55, height: 15 }])
  expect(placeSplits(pair, "b", 56, 15, 19).panes).toHaveLength(2)
  expect(placeSplits(pair, "b", 55, 15, 20).dividers).toMatchObject([{ x: 0, y: 7, width: 55, height: 1 }])
  expect(placeSplits(vertical, "b", 90, 14, 20).dividers[0]?.width).toBe(1)
  expect(placeSplits(vertical, "b", 90, 15, 20).dividers[0]?.width).toBe(90)
  expect(placeSplits(vertical, "b", 26, 23).panes).toHaveLength(1)
})

test("drop previews track the closest edge, excluding dividers and outer margins", () => {
  const pane = { tab: "a", x: 10, y: 5, width: 41, height: 15 }
  const panes = [pane, { ...pane, x: 52, tab: "b" }]
  expect(paneDrop(panes, 30, 12)).toEqual({ tab: "a", rect: pane, direction: undefined })
  expect(paneDrop(panes, 10, 12)).toMatchObject({ direction: "left", rect: { x: 10, width: 20 } })
  expect(paneDrop(panes, 50, 12)).toMatchObject({ direction: "right", rect: { x: 31, width: 20 } })
  expect(paneDrop(panes, 70, 5)).toMatchObject({ tab: "b", direction: "up", rect: { y: 5, height: 7 } })
  expect(paneDrop(panes, 70, 19)).toMatchObject({ direction: "down", rect: { y: 13, height: 7 } })
  expect(paneDrop(panes, 51, 6)).toBeUndefined()
  expect(paneDrop(panes, 10, 20)).toBeUndefined()
})

test("dropping moves visible tabs and inserts hidden tabs without duplicating panes", () => {
  const sized = resizeSplit(nested, "b", 35)
  expect(dropTab(sized, "a", "b")).toEqual({
    ...pair, first: b, second: { axis: "column", ratio: 35, first: { tab: "c" }, second: a },
  })
  expect(dropTab(nested, "c", "a", "left")).toEqual({ ...pair, first: splitLeaf(a, "a", "c", "left") })
  expect(dropTab(pair, "c", "b", "up")).toEqual(nested)
  expect(dropTab(pair, "c", "a")).toEqual({ ...pair, first: { tab: "c" } })
  expect(dropTab(nested, "b", "b", "down")).toBe(nested)
  expect(dropTab(nested, "b", "missing")).toBe(nested)
  let full = nested
  for (let i = 3; i < MAX_PANES; i++) full = splitLeaf(full, "a", String(i), "down")
  expect(dropTab(full, "new", "a", "left")).toBe(full)
  expect(new Set(splitTabs(dropTab(full, "b", "a", "left")))).toEqual(new Set(splitTabs(full)))
})

test("divider placement honors the requested percentage, reserving room for nested panes", () => {
  const tree = resizeSplit(nested, "b", 25)
  expect(placeSplits(tree, "a", 101, 41)).toMatchObject({
    panes: [
      { tab: "a", x: 0, y: 0, width: 50, height: 41 },
      { tab: "c", x: 51, y: 0, width: 50, height: 10 },
      { tab: "b", x: 51, y: 11, width: 50, height: 30 },
    ],
    dividers: [{ x: 50, y: 0, width: 1, height: 41 }, { x: 51, y: 10, width: 50, height: 1 }],
  })
  const wide = splitLeaf(pair, "a", "c", "left")
  expect(placeSplits(wide, "b", 84, 12).panes.map(p => p.width)).toEqual([27, 28, 27])
  expect(placeSplits(nested, "b", 84, 12).panes.map(p => p.width)).toEqual([27, 27, 28])
  const auto = splitLeaf(pair, "a", "c", "auto")
  expect(placeSplits(auto, "b", 114, 12).panes.map(p => p.width)).toEqual([42, 43, 27])
  expect(placeSplits(wide, "b", 32, 23).panes.map(p => p.height)).toEqual([7, 7, 7])
  expect(placeSplits(resizeSplit(pair, "a", 80), "b", 56, 7).panes.map(p => p.width)).toEqual([28, 27])
})

test("dragging nested dividers uses the clicked branch's own bounds even when neither child is a leaf", () => {
  const tree = splitLeaf(splitLeaf(nested, "a", "d", "down"), "b", "e", "right")
  const { dividers } = placeSplits(tree, "a", 201, 41)
  const outer = dividers[1]!
  const inner = dividers[3]!
  expect(dragSplit(tree, outer, 100, 9)).toBe(tree)
  expect(dragSplit(tree, outer, -10, 9)).toMatchObject({ ratio: 20 })
  expect(dragSplit(tree, outer, 400, 9)).toMatchObject({ ratio: 72 })
  const next = dragSplit(tree, inner, 166, 2)
  expect(next).toMatchObject({ ratio: 50, second: { ratio: 50, second: { ratio: 66 } } })
  expect(placeSplits(next, "a", 201, 41).dividers[3]!.x).toBe(166)
  expect(dragSplit(next, outer, 111, 20)).toBe(next)
  expect(dragSplit(pair, placeSplits(pair, "a", 201, 41).dividers[0]!, 999, 1)).toMatchObject({ ratio: 80 })
})

test("stacked dividers move one row at a time, respecting pane minima and automatic stacking", () => {
  const tree = splitLeaf(splitLeaf(a, "a", "b", "down"), "b", "c", "down")
  const { dividers } = placeSplits(tree, "a", 101, 49)
  const inner = dividers[1]!
  for (const y of [inner.y - 1, inner.y + 1]) {
    const next = dragSplit(tree, inner, 100, y)
    expect(placeSplits(next, "a", 101, 49).dividers[1]!.y).toBe(y)
  }
  const min = dragSplit(tree, inner, 0, -50)
  expect(placeSplits(min, "a", 101, 49).panes[1]!.height).toBe(7)
  const narrow = placeSplits(pair, "a", 40, 41).dividers[0]!
  expect(dragSplit(pair, narrow, 12, 30)).toMatchObject({ axis: "row", ratio: 75 })
  const fixed = placeSplits(pair, "a", 40, 15, 21).dividers[0]!
  expect(dragSplit(pair, fixed, 12, 30)).toBe(pair)
})

test("resize always retains focus, tiles the window without overlap, and never changes saved geometry", () => {
  let tree = splitLeaf(nested, "a", "d", "down")
  for (const tab of ["a", "b", "c", "d"]) tree = splitLeaf(tree, tab, tab + "2", "right")
  const initial = placeSplits(tree, "a", 140, 36)
  expect(initial.panes).toHaveLength(8)
  for (const tab of splitTabs(tree)) {
    for (const [width, height] of [[20, 4], [27, 7], [40, 25], [88, 15], [95, 22], [140, 36]] as const) {
      const { panes, dividers } = placeSplits(tree, tab, width, height)
      expect(panes.map(p => p.tab)).toContain(tab)
      expect(panes.every(p => p.width >= Math.min(27, width) && p.height >= Math.min(7, height))).toBe(true)
      expect(dividers).toHaveLength(panes.length - 1)
      const all = [...panes, ...dividers]
      expect(all.reduce((sum, p) => sum + p.width * p.height, 0)).toBe(width * height)
      for (const p of all) {
        expect(p.x >= 0 && p.y >= 0 && p.x + p.width <= width && p.y + p.height <= height).toBe(true)
        expect(all.some(q => p !== q && p.x < q.x + q.width && q.x < p.x + p.width
          && p.y < q.y + q.height && q.y < p.y + p.height)).toBe(false)
      }
    }
  }
  expect(placeSplits(tree, "a", 140, 36)).toEqual(initial)
})

test("a pane's neighbor shares its edge, and the larger overlap wins", () => {
  const panes = [
    { tab: "a", x: 0, y: 0, width: 40, height: 20 },
    { tab: "b", x: 41, y: 0, width: 40, height: 9 },
    { tab: "c", x: 41, y: 10, width: 40, height: 10 },
  ]
  expect(paneNeighbor(panes, "a", "right")).toBe("c")
  expect(paneNeighbor(panes, "b", "left")).toBe("a")
  expect(paneNeighbor(panes, "b", "down")).toBe("c")
  expect(paneNeighbor(panes, "c", "up")).toBe("b")
  expect(paneNeighbor(panes, "a", "left")).toBeUndefined()
  expect(paneNeighbor(panes, "b", "up")).toBeUndefined()
  expect(paneNeighbor(panes, "missing", "left")).toBeUndefined()
  // Moving swaps the two leaves, so the same pair stays split the same way.
  const tree = { axis: "row", ratio: 50, first: a, second: b } as const
  expect(dropTab(tree, "b", paneNeighbor(placeSplits(tree, "b", 120, 20).panes, "b", "left")!)).toEqual({ ...tree, first: b, second: a })
})
