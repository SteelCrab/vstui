import { describe, expect, test } from "bun:test"
import { evaluate, MAX_WHEN_DEPTH, MAX_WHEN_LENGTH, parseWhen, type When } from "../src/when"

function when(text: string): When {
  const parsed = parseWhen(text)
  if ("error" in parsed) throw new Error(parsed.error)
  return parsed.when
}

const run = (text: string, ctx: Record<string, unknown>) => evaluate(when(text), (key) => ctx[key])

describe("when clauses", () => {
  test("a key is true when its value is truthy; unknown keys are false", () => {
    expect(run("editorTextFocus", { editorTextFocus: true })).toBe(true)
    expect(run("editorTextFocus", { editorTextFocus: false })).toBe(false)
    expect(run("noSuchKey", {})).toBe(false)
    expect(run("!noSuchKey", {})).toBe(true)
    expect(run("true", {})).toBe(true)
    expect(run("false", {})).toBe(false)
  })

  test("&& binds tighter than ||, ! tighter than both", () => {
    const ctx = { a: true, b: false, c: true }
    expect(run("a || b && c", ctx)).toBe(true)
    expect(run("b && c || a", ctx)).toBe(true)
    expect(run("!a || c", ctx)).toBe(true)
    expect(run("!a && c", ctx)).toBe(false)
    expect(run("!(a && b)", ctx)).toBe(true)
    expect(run("(a || b) && !c", ctx)).toBe(false)
    expect(run("!!a", ctx)).toBe(true)
  })

  test("== and != compare with strings, numbers and booleans", () => {
    const ctx = { editorLangId: "typescript", count: 2, on: true, activeViewlet: "workbench.view.explorer" }
    expect(run("editorLangId == typescript", ctx)).toBe(true)
    expect(run("editorLangId == 'typescript'", ctx)).toBe(true)
    expect(run('editorLangId == "rust"', ctx)).toBe(false)
    expect(run("editorLangId != rust", ctx)).toBe(true)
    expect(run("editorLangId === typescript", ctx)).toBe(true)
    expect(run("count == 2", ctx)).toBe(true)
    expect(run("on == true", ctx)).toBe(true)
    expect(run("on != false", ctx)).toBe(true)
    expect(run("activeViewlet == workbench.view.explorer", ctx)).toBe(true)
    expect(run("missing == x", ctx)).toBe(false)
    expect(run("missing != x", ctx)).toBe(true)
    expect(run("count > 1 && count <= 2 && count < 3 && count >= 2", ctx)).toBe(true)
  })

  test("=~ matches a regular expression", () => {
    const ctx = { resourceFilename: "Cargo.toml", resourceExtname: ".TS" }
    expect(run("resourceFilename =~ /^cargo\\.toml$/i", ctx)).toBe(true)
    expect(run("resourceFilename =~ /\\.json$/", ctx)).toBe(false)
    expect(run("resourceExtname =~ /ts/", ctx)).toBe(false)
    expect(run("missing =~ /x/", ctx)).toBe(false)
    expect(run("resourceFilename =~ /a/ && resourceExtname == .TS", ctx)).toBe(true)
  })

  test("in and not in look in a list or an object of another key", () => {
    const ctx = { resourceFilename: "a.rs", supported: ["a.rs", "b.rs"], map: { "a.rs": true }, nothing: 3 }
    expect(run("resourceFilename in supported", ctx)).toBe(true)
    expect(run("resourceFilename in map", ctx)).toBe(true)
    expect(run("resourceFilename in nothing", ctx)).toBe(false)
    expect(run("resourceFilename not in supported", ctx)).toBe(false)
    expect(run("resourceFilename in missing", ctx)).toBe(false)
  })

  test("config keys read settings", () => {
    expect(run("config.editor.lineNumbers == off", { "config.editor.lineNumbers": "off" })).toBe(true)
  })

  test("bad clauses are errors", () => {
    for (const text of ["a &&", "(a", "a b", "== a", "a =~ x", "a || || b", "a)"]) {
      expect("error" in parseWhen(text)).toBe(true)
    }
  })

  test("a huge or deeply nested clause is an error, not a hang or a stack overflow", () => {
    expect(parseWhen(`${"(".repeat(MAX_WHEN_DEPTH)}a${")".repeat(MAX_WHEN_DEPTH)}`)).toMatchObject({ when: { type: "key", key: "a" } })
    expect(parseWhen(`${"!".repeat(MAX_WHEN_DEPTH)}a`)).toHaveProperty("when")
    for (const text of [`${"(".repeat(4000)}a${")".repeat(4000)}`, `${"!".repeat(9000)}a`, `${"(!".repeat(MAX_WHEN_DEPTH)}a`]) {
      expect(parseWhen(text)).toEqual({ error: "the clause nests too deep" })
    }
    const long = Array.from({ length: MAX_WHEN_LENGTH }, (_, i) => `k${i}`).join(" && ")
    const started = performance.now()
    expect(parseWhen(long)).toEqual({ error: "the clause is too long" })
    expect(performance.now() - started).toBeLessThan(1000)
    expect(parseWhen("a && ".repeat(100) + "b")).toHaveProperty("when")
  })
})
