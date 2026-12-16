import { describe, expect, test } from "bun:test"
import type { Problem } from "@vstui/protocol"
import type { KeyInput } from "../src/keymap"
import { ProblemsModel, statusProblems } from "../src/problems"

function key(name: string, mods: Partial<KeyInput> = {}): KeyInput {
  return { name, sequence: name.length === 1 ? name : "", ctrl: false, shift: false, meta: false, option: false, ...mods }
}

function problem(line: number, message: string, severity: Problem["severity"] = "error", source?: string): Problem {
  return { line, column: 2, endLine: line, endColumn: 4, severity, message, source }
}

function model(): ProblemsModel {
  const m = new ProblemsModel("/w")
  m.set("/w/src/b.rs", [problem(3, "unused variable", "warning", "rustc"), problem(9, "bad type")])
  m.set("/w/a.rs", [problem(0, "missing semicolon")])
  return m
}

const shown = (m: ProblemsModel) =>
  m.rows().map((r) => (r.kind === "file" ? `${r.name} ${r.folder} ${r.count}` : `  ${r.problem.message}`))

describe("ProblemsModel", () => {
  test("problems are grouped by file, files by path", () => {
    expect(shown(model())).toEqual(["a.rs  1", "  missing semicolon", "b.rs src 2", "  unused variable", "  bad type"])
  })

  test("counts by severity", () => {
    const m = model()
    m.set("/w/c.rs", [problem(1, "note", "info"), problem(2, "hint", "hint")])
    expect(m.counts()).toEqual({ errors: 2, warnings: 1, infos: 1 })
  })

  test("a file without problems leaves the list", () => {
    const m = model()
    m.set("/w/a.rs", [])
    expect(shown(m)).toEqual(["b.rs src 2", "  unused variable", "  bad type"])
  })

  test("each source keeps its own problems of a file", () => {
    const m = model()
    m.set("/w/a.rs", [problem(5, "from elsewhere")], "other")
    expect(shown(m).slice(0, 3)).toEqual(["a.rs  2", "  missing semicolon", "  from elsewhere"])
  })

  test("the filter matches message, source and file, ignoring case", () => {
    const m = model()
    m.filter.set("RUSTC")
    expect(shown(m)).toEqual(["b.rs src 1", "  unused variable"])
    m.filter.set("a.rs")
    expect(shown(m)).toEqual(["a.rs  1", "  missing semicolon"])
  })

  test("the selection moves over problems only; enter opens the selected one", () => {
    const m = model()
    expect(m.current()?.problem.message).toBe("missing semicolon")
    m.key(key("down"))
    expect(m.current()?.problem.message).toBe("unused variable")
    expect(m.current()?.path).toBe("/w/src/b.rs")
    m.key(key("down"))
    m.key(key("down"))
    expect(m.current()?.problem.message).toBe("bad type")
    m.key(key("up"))
    expect(m.current()?.problem.message).toBe("unused variable")
    expect(m.key(key("return"))).toBe("open")
    expect(m.key(key("escape"))).toBe("close")
  })

  test("typing edits the filter and keeps a problem selected", () => {
    const m = model()
    m.key(key("down"))
    expect(m.key(key("b"))).toBeNull()
    m.key(key("a"))
    m.key(key("d"))
    expect(m.filter.text).toBe("bad")
    expect(m.current()?.problem.message).toBe("bad type")
  })

  test("status bar text", () => {
    expect(statusProblems({ errors: 2, warnings: 1, infos: 0 })).toBe("⊗ 2 ⚠ 1")
    expect(statusProblems({ errors: 0, warnings: 0, infos: 3 })).toBe("⊗ 0 ⚠ 0 ⓘ 3")
  })
})
