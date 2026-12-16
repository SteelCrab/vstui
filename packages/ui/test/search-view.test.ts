import { describe, expect, test } from "bun:test"
import type { LineMatch, WorkspaceSearchResult } from "@vstui/protocol"
import type { KeyInput } from "../src/keymap"
import { replaceQuestion, SearchModel } from "../src/search-view"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function hit(line: number, preview = "x"): LineMatch {
  return { line, start: 0, end: 1, preview, previewStart: 0 }
}

/** a.rs with two matches, b.txt with one. */
function result(over: Partial<WorkspaceSearchResult> = {}): WorkspaceSearchResult {
  return {
    files: [
      { path: "a.rs", matches: [hit(0), hit(3)] },
      { path: "src/b.txt", matches: [hit(1)] },
    ],
    matchCount: 3,
    truncated: false,
    ...over,
  }
}

function withResult(): SearchModel {
  const m = new SearchModel()
  m.query.set("x")
  m.setResult(result())
  return m
}

describe("SearchModel keys in the fields", () => {
  test("tab and shift+tab move through the fields", () => {
    const m = withResult()
    const order: string[] = []
    for (let i = 0; i < 5; i++) {
      m.key(key("tab"))
      order.push(m.field)
    }
    expect(order).toEqual(["replace", "include", "exclude", "results", "query"])
    m.key(key("tab", { shift: true }))
    expect(m.field).toBe("results")
  })

  test("tab skips the results when there are none", () => {
    const m = new SearchModel()
    m.field = "exclude"
    m.key(key("tab"))
    expect(m.field as string).toBe("query")
  })

  const cases: [string, KeyInput, string, unknown][] = [
    ["escape closes", key("escape"), "query", "close"],
    ["alt+r toggles regex", key("r", { meta: true }), "query", "change"],
    ["typing in the query searches", key("a"), "query", "change"],
    ["typing in include searches", key("a"), "include", "change"],
    ["typing in replace does not search", key("a"), "replace", null],
    ["enter in the query searches now", key("return"), "query", "searchNow"],
    ["enter in exclude searches now", key("return"), "exclude", "searchNow"],
    ["enter in replace replaces all", key("return"), "replace", "replaceAll"],
    ["left only moves", key("left"), "query", null],
  ]
  for (const [name, input, field, want] of cases) {
    test(name, () => {
      const m = withResult()
      m.field = field as never
      expect(m.key(input)).toBe(want as never)
    })
  }

  test("alt+r turns regex on", () => {
    const m = new SearchModel()
    m.key(key("r", { option: true }))
    expect(m.params().query.regex).toBe(true)
  })

  test("down in a field goes to the results", () => {
    const m = withResult()
    m.field = "include"
    m.key(key("down"))
    expect(m.field as string).toBe("results")
  })
})

describe("SearchModel results", () => {
  test("rows list each file, then its matches", () => {
    const rows = withResult().rows()
    expect(rows.map((r) => (r.kind === "file" ? `file ${r.path} ${r.count}` : `match ${r.match.line}`))).toEqual([
      "file a.rs 2",
      "match 0",
      "match 3",
      "file src/b.txt 1",
      "match 1",
    ])
  })

  test("enter on a file row folds it, and a new result keeps the fold", () => {
    const m = withResult()
    m.field = "results"
    expect(m.key(key("return"))).toBe(null)
    expect(m.rows().length).toBe(3)
    m.setResult(result())
    expect(m.rows().length).toBe(3)
    expect(m.rows()[0]).toMatchObject({ kind: "file", collapsed: true })
  })

  test("enter on a match opens it", () => {
    const m = withResult()
    m.field = "results"
    m.key(key("down"))
    expect(m.key(key("return"))).toBe("open")
    expect(m.current()).toMatchObject({ kind: "match", path: "a.rs" })
  })

  test("left on a match selects its file row", () => {
    const m = withResult()
    m.field = "results"
    m.selected = 2
    m.key(key("left"))
    expect(m.selected).toBe(0)
  })

  test("left folds a file row and right unfolds it", () => {
    const m = withResult()
    m.field = "results"
    m.key(key("left"))
    expect(m.rows().length).toBe(3)
    m.key(key("right"))
    expect(m.rows().length).toBe(5)
  })

  test("up on the first row goes back to the query", () => {
    const m = withResult()
    m.field = "results"
    m.key(key("up"))
    expect(m.field as string).toBe("query")
  })

  test("down stops at the last row", () => {
    const m = withResult()
    m.field = "results"
    for (let i = 0; i < 9; i++) m.key(key("down"))
    expect(m.selected).toBe(4)
  })
})

describe("SearchModel summary", () => {
  const cases: [string, WorkspaceSearchResult | null, string, boolean][] = [
    ["no result yet", null, "", false],
    ["no matches", result({ files: [], matchCount: 0 }), "No results", false],
    ["one", result({ files: [{ path: "a", matches: [hit(0)] }], matchCount: 1 }), "1 result in 1 file", false],
    ["many", result(), "3 results in 2 files", false],
    ["truncated", result({ matchCount: 10000, truncated: true }), "10000 results in 2 files (first 10000 shown)", false],
    ["error", result({ files: [], matchCount: 0, error: "unclosed group" }), "unclosed group", true],
  ]
  for (const [name, r, text, error] of cases) {
    test(name, () => {
      const m = new SearchModel()
      m.query.set("x")
      m.setResult(r)
      expect(m.summary()).toEqual({ text, error })
    })
  }

  test("an empty query shows nothing", () => {
    const m = new SearchModel()
    m.setResult(result())
    expect(m.summary()).toEqual({ text: "", error: false })
  })
})

describe("replaceQuestion", () => {
  test("counts matches and files", () => {
    expect(replaceQuestion(result(), "y")).toBe('Press Enter again to replace 3 matches in 2 files with "y".')
  })

  test("one match in one file", () => {
    const one = result({ files: [{ path: "a", matches: [hit(0)] }], matchCount: 1 })
    expect(replaceQuestion(one, "")).toBe('Press Enter again to replace 1 match in 1 file with "".')
  })

  test("a cut result does not claim exact counts", () => {
    const cut = result({ matchCount: 10000, truncated: true })
    expect(replaceQuestion(cut, "y")).toBe('Press Enter again to replace 10000+ matches in 2+ files with "y".')
  })
})
