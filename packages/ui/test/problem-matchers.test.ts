import { describe, expect, test } from "bun:test"
import { clean, MAX_LINE, MatcherRegistry, OutputLines, type Matcher } from "../src/problem-matchers"

function matcher(value: unknown): Matcher {
  const { matchers, errors } = new MatcherRegistry().compile([value], "/w")
  expect(errors).toEqual([])
  return matchers[0]!
}

/** The problems of some lines, as `path:line:col severity message [code]`. */
function problems(m: Matcher, lines: string[]): string[] {
  return lines.flatMap((l) => {
    const p = m.line(l).problem
    if (!p) return []
    const { range, severity, message, code } = p.diagnostic
    return [`${p.path}:${range.start.line + 1}:${range.start.character + 1} ${severity} ${message}${code ? ` [${code}]` : ""}`]
  })
}

describe("built-in matchers", () => {
  test("$tsc: both output styles, relative to the workspace", () => {
    const m = matcher("$tsc")
    expect(
      problems(m, [
        "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
        "src/b.ts:10:1 - warning TS6133: 'x' is declared but its value is never read.",
        "Found 2 errors.",
      ]),
    ).toEqual(["/w/src/a.ts:3:7 0 Type 'string' is not assignable to type 'number'. [2322]", "/w/src/b.ts:10:1 1 'x' is declared but its value is never read. [6133]"])
  })

  test("$rustc: two lines make a problem", () => {
    const m = matcher("$rustc")
    expect(
      problems(m, [
        "   Compiling x v0.1.0 (/w)",
        "error[E0425]: cannot find value `y` in this scope",
        " --> src/main.rs:2:5",
        "  |",
        "warning: unused variable: `z`",
        "  --> /abs/lib.rs:7:9",
      ]),
    ).toEqual(["/w/src/main.rs:2:5 0 cannot find value `y` in this scope [E0425]", "/abs/lib.rs:7:9 1 unused variable: `z`"])
  })

  test("$eslint-stylish: a file line, then a loop of problems", () => {
    const m = matcher("$eslint-stylish")
    expect(
      problems(m, [
        "/w/src/a.js",
        "  1:10  error  'x' is defined but never used  no-unused-vars",
        "  3:1   warning  Unexpected console statement  no-console",
        "",
        "/w/src/b.js",
        "  2:2  error  Missing semicolon  semi",
        "",
        "✖ 3 problems (2 errors, 1 warning)",
      ]),
    ).toEqual([
      "/w/src/a.js:1:10 0 'x' is defined but never used [no-unused-vars]",
      "/w/src/a.js:3:1 1 Unexpected console statement [no-console]",
      "/w/src/b.js:2:2 0 Missing semicolon [semi]",
    ])
  })

  test("$gcc, $go, $msCompile, $eslint-compact", () => {
    expect(problems(matcher("$gcc"), ["main.c:4:2: fatal error: x.h: No such file"])).toEqual(["/w/main.c:4:2 0 x.h: No such file"])
    expect(problems(matcher("$go"), ["./main.go:12:3: undefined: foo"])).toEqual(["/w/main.go:12:3 0 undefined: foo"])
    expect(problems(matcher("$msCompile"), ["C:\\src\\a.cs(10,5): error CS1002: ; expected"])).toEqual(["C:\\src\\a.cs:10:5 0 ; expected [CS1002]"])
    expect(problems(matcher("$eslint-compact"), ["/w/a.js: line 2, col 3, Warning - Bad thing (rule-x)"])).toEqual(["/w/a.js:2:3 1 Bad thing [rule-x]"])
  })

  test("$tsc-watch tells when a run begins and ends", () => {
    const m = matcher("$tsc-watch")
    expect(m.watches).toBe(true)
    expect(m.active).toBe(true)
    expect(m.line("[10:00:00 AM] Starting compilation in watch mode...").begin).toBe(true)
    expect(problems(m, ["src/a.ts(1,1): error TS1005: ';' expected."])).toHaveLength(1)
    expect(m.line("[10:00:02 AM] Found 1 error. Watching for file changes.").end).toBe(true)
    expect(m.active).toBe(false)
    expect(m.line("[10:01:00 AM] File change detected. Starting incremental compilation...").begin).toBe(true)
  })
})

describe("custom matchers", () => {
  test("a pattern object with severity, file locations and a base", () => {
    const m = matcher({
      owner: "mine",
      fileLocation: ["relative", "${workspaceFolder}/sub"],
      severity: "warning",
      pattern: { regexp: "^(.*)@(\\d+): (.*)$", file: 1, line: 2, message: 3 },
    })
    const found = m.line("x/y.txt@4: odd")!.problem!
    expect(found.path).toBe("/w/sub/x/y.txt")
    expect(found.diagnostic).toEqual({
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 1_000_000 } },
      severity: 1,
      message: "odd",
      source: "mine",
    })
    const based = matcher({ base: "$tsc", owner: "other", fileLocation: "absolute" })
    expect(problems(based, ["/abs/a.ts(1,2): error TS1: m"])).toEqual(["/abs/a.ts:1:2 0 m [1]"])
  })

  test("a location group, kind file, and default groups", () => {
    const loc = matcher({ pattern: { regexp: "^(.*)\\((\\d+,\\d+,\\d+,\\d+)\\): (.*)$", file: 1, location: 2, message: 3 } })
    expect(loc.line("a.c(2,3,4,5): bad")!.problem!.diagnostic.range).toEqual({ start: { line: 1, character: 2 }, end: { line: 3, character: 4 } })
    const file = matcher({ pattern: { regexp: "^(.*): (.*)$", kind: "file", file: 1, message: 2 } })
    expect(file.line("a.c: broken")!.problem!.diagnostic.range.start).toEqual({ line: 0, character: 0 })
    const defaults = matcher({ pattern: { regexp: "^(.*):(\\d+):(\\d+)" } })
    const p = defaults.line("a.c:5:6 rest")!.problem!
    expect([p.path, p.diagnostic.range.start, p.diagnostic.message]).toEqual(["/w/a.c", { line: 4, character: 5 }, "a.c:5:6"])
  })

  test("errors name what is wrong; the others still compile", () => {
    const { matchers, errors } = new MatcherRegistry().compile(["$nope", { pattern: { regexp: "(" } }, { owner: "x" }, "$tsc"], "/w")
    expect(matchers).toHaveLength(1)
    expect(errors[0]).toBe("There is no problem matcher $nope.")
    expect(errors[1]).toContain("regular expression")
    expect(errors[2]).toBe("The problem matcher x has no pattern.")
  })

  test("extensions add named matchers and patterns", () => {
    const registry = new MatcherRegistry()
    registry.addPattern("mypat", { regexp: "^E (.*):(\\d+) (.*)$", file: 1, line: 2, message: 3 })
    registry.addMatcher("mine", { owner: "mine", fileLocation: "absolute", pattern: "$mypat" })
    const m = registry.compile(["$mine"], "/w").matchers[0]!
    expect(problems(m, ["E /a:3 bad"])).toEqual(["/a:3:1 0 bad"])
  })
})

describe("output lines", () => {
  test("chunks become clean lines", () => {
    const out = new OutputLines()
    expect(out.push("\x1b[31merror\x1b[0m: one\r\ntw")).toEqual(["error: one"])
    expect(out.push("o\r\n\x1b]0;title\x07three")).toEqual(["two"])
    expect(out.end()).toEqual(["three"])
    expect(out.end()).toEqual([])
  })

  test("a carriage return starts the line over", () => {
    expect(clean("10%\r50%\r100%")).toBe("100%")
    expect(clean("done\r")).toBe("done")
  })

  test("a severity word the matcher does not know takes the matcher's severity", () => {
    const m = matcher({ owner: "mine", severity: "warning", pattern: { regexp: "^(\\w+) (.*)$", severity: 1, file: 2, message: 2 } })
    expect(m.line("fatal a.txt")!.problem!.diagnostic.severity).toBe(1)
    expect(m.line("error a.txt")!.problem!.diagnostic.severity).toBe(0)
    const plain = matcher({ owner: "mine", pattern: { regexp: "^(\\w+) (.*)$", severity: 1, file: 2, message: 2 } })
    expect(plain.line("fatal a.txt")!.problem!.diagnostic.severity).toBe(0)
  })

  test("progress output with carriage returns costs little and keeps the last state", () => {
    const out = new OutputLines()
    const start = performance.now()
    let lines = 0
    for (let i = 0; i < 100_000; i++) lines += out.push(`${"#".repeat(i % 80)} ${i}\r`).length
    expect(lines).toBe(0)
    expect(out.push("\n")).toEqual(["#".repeat(99_999 % 80) + " 99999"])
    expect(performance.now() - start).toBeLessThan(500)
    // A CRLF split between chunks still ends the line.
    expect(out.push("abc\r")).toEqual([])
    expect(out.push("\nnext")).toEqual(["abc"])
  })

  test("a long line reaches the matchers cut short, and takes milliseconds", () => {
    const m = matcher("$eslint-compact")
    const out = new OutputLines()
    const long = "a: ".repeat(10_300)
    const start = performance.now()
    const lines = [...out.push(long), ...out.push(long + "\n"), ...out.end()]
    for (const line of lines) m.line(line)
    expect(lines.map((l) => l.length)).toEqual([MAX_LINE])
    expect(performance.now() - start).toBeLessThan(1000)
    // Output with no line break at all does not grow without end.
    for (let i = 0; i < 1000; i++) out.push("x".repeat(10_000))
    expect(out.end()[0]!.length).toBe(MAX_LINE)
  })
})

