// Problem matchers, as VS Code's tasks use them: regular expressions over a
// task's output lines that find problems (file, line, column, severity,
// message), one line or several (`loop`), and for watch tasks the lines
// that begin and end a run.
//
// Patterns are JavaScript regular expressions, as in VS Code, so the
// matchers of tasks.json and extensions work as they are.

import type { ExternalDiagnostic } from "@vstui/protocol"
import { t } from "./l10n"

/** A pattern as tasks.json writes it. */
export type PatternDef = {
  regexp: string
  kind?: "file" | "location"
  file?: number
  location?: number
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
  severity?: number
  code?: number
  message?: number
  loop?: boolean
}

type BackgroundPattern = string | { regexp: string; file?: number }

/** A matcher as tasks.json writes it. */
export type MatcherDef = {
  base?: string
  owner?: string
  source?: string
  severity?: string
  fileLocation?: string | string[]
  pattern?: string | PatternDef | PatternDef[]
  background?: { activeBegin?: boolean; beginsPattern?: BackgroundPattern; endsPattern?: BackgroundPattern }
  watching?: { activeBegin?: boolean; beginsPattern?: BackgroundPattern; endsPattern?: BackgroundPattern }
}

/** VS Code's own named patterns (`"pattern": "$tsc"`). */
const PATTERNS: Record<string, PatternDef[]> = {
  $tsc: [
    {
      regexp: "^([^\\s].*)[\\(:](\\d+)[,:](\\d+)(?:\\):\\s+|\\s+-\\s+)(error|warning|info)\\s+TS(\\d+)\\s*:\\s*(.*)$",
      file: 1,
      line: 2,
      column: 3,
      severity: 4,
      code: 5,
      message: 6,
    },
  ],
  $gcc: [{ regexp: "^(.*?):(\\d+):(\\d*):?\\s+(?:fatal\\s+)?(warning|error):\\s+(.*)$", file: 1, line: 2, column: 3, severity: 4, message: 5 }],
  $go: [{ regexp: "^([^:]*: )?((.:)?[^:]*):(\\d+)(:(\\d+))?: (.*)$", file: 2, line: 4, column: 6, message: 7 }],
  $msCompile: [
    {
      regexp:
        "^(?:\\s*\\d+>)?(\\S.*?)(?:\\((\\d+|\\d+,\\d+|\\d+,\\d+,\\d+,\\d+)\\))?\\s*:\\s+(?:(\\S+)\\s+)?((?:fatal +)?error|warning|info)\\s+(\\w+\\d+)?\\s*:\\s*(.*)$",
      kind: "location",
      file: 1,
      location: 2,
      severity: 4,
      code: 5,
      message: 6,
    },
  ],
  $lessCompile: [{ regexp: "^\\s*(.*) in file (.*) line no. (\\d+)$", kind: "location", message: 1, file: 2, line: 3 }],
  $jshint: [{ regexp: "^(.*):\\s+line\\s+(\\d+),\\s+col\\s+(\\d+),\\s(.+?)(?:\\s+\\((\\w)(\\d+)\\))?$", file: 1, line: 2, column: 3, message: 4, severity: 5, code: 6 }],
  "$jshint-stylish": [
    { regexp: "^(.+)$", file: 1 },
    { regexp: "^\\s+line\\s+(\\d+)\\s+col\\s+(\\d+)\\s+(.+?)(?:\\s+\\((\\w)(\\d+)\\))?$", line: 1, column: 2, message: 3, severity: 4, code: 5, loop: true },
  ],
  "$eslint-compact": [
    { regexp: "^(.+):\\sline\\s(\\d+),\\scol\\s(\\d+),\\s(Error|Warning|Info)\\s-\\s(.+)\\s\\((.+)\\)$", file: 1, line: 2, column: 3, severity: 4, message: 5, code: 6 },
  ],
  "$eslint-stylish": [
    { regexp: "^((?:[a-zA-Z]:)?[^\\s].*)$", kind: "location", file: 1 },
    { regexp: "^\\s+(\\d+):(\\d+)\\s+(error|warning|info)\\s+(.+?)(?:\\s\\s+(.*))?$", line: 1, column: 2, severity: 3, message: 4, code: 5, loop: true },
  ],
  $rustc: [
    { regexp: "^(warning|warn|error)(?:\\[(.*?)\\])?: (.*)$", severity: 1, code: 2, message: 3 },
    { regexp: "^[\\s->=]*(.*?):([1-9]\\d*):([1-9]\\d*)\\s*$", file: 1, line: 2, column: 3 },
  ],
}

const TSC_WATCH_BEGIN =
  "^\\s*(?:message TS6032:|\\[?\\D*.{1,2}[:.].{1,2}[:.].{1,2}\\D*(├\\D*\\d{1,2}\\D+┤)?(?:\\]| -)) (Starting compilation in watch mode|File change detected\\. Starting incremental compilation)\\.\\.\\."
const TSC_WATCH_END =
  "^\\s*(?:message TS6042:|\\[?\\D*.{1,2}[:.].{1,2}[:.].{1,2}\\D*(├\\D*\\d{1,2}\\D+┤)?(?:\\]| -)) (?:Compilation complete\\.|Found \\d+ errors?\\.) Watching for file changes\\."

/** VS Code's built-in matchers, and the common ones extensions add. */
const BUILT_IN: Record<string, MatcherDef> = {
  $tsc: { owner: "typescript", source: "ts", fileLocation: "relative", pattern: "$tsc" },
  "$tsc-watch": {
    owner: "typescript",
    source: "ts",
    fileLocation: "relative",
    pattern: "$tsc",
    background: { activeBegin: true, beginsPattern: TSC_WATCH_BEGIN, endsPattern: TSC_WATCH_END },
  },
  $gcc: { owner: "cpp", source: "gcc", fileLocation: ["relative", "${workspaceFolder}"], pattern: "$gcc" },
  $go: { owner: "go", source: "go", fileLocation: ["relative", "${workspaceFolder}"], pattern: "$go" },
  $msCompile: { owner: "msCompile", fileLocation: "absolute", pattern: "$msCompile" },
  $lessCompile: { owner: "lessCompile", source: "less", fileLocation: "absolute", severity: "error", pattern: "$lessCompile" },
  $jshint: { owner: "jshint", source: "jshint", fileLocation: "absolute", pattern: "$jshint" },
  "$jshint-stylish": { owner: "jshint", source: "jshint", fileLocation: "absolute", pattern: "$jshint-stylish" },
  "$eslint-compact": { owner: "eslint", source: "eslint", fileLocation: "absolute", pattern: "$eslint-compact" },
  "$eslint-stylish": { owner: "eslint", source: "eslint", fileLocation: "absolute", pattern: "$eslint-stylish" },
  // rust-analyzer's.
  $rustc: { owner: "rustc", source: "rustc", fileLocation: ["autoDetect", "${workspaceFolder}"], pattern: "$rustc" },
  "$rustc-watch": {
    owner: "rustc",
    source: "rustc",
    fileLocation: ["autoDetect", "${workspaceFolder}"],
    pattern: "$rustc",
    background: { beginsPattern: "^\\[Running\\b", endsPattern: "^\\[Finished running\\b" },
  },
}

/** A problem a matcher found, in VS Code's positions. */
export type FoundProblem = { path: string; diagnostic: ExternalDiagnostic }

type Pattern = PatternDef & { re: RegExp }

/** What the lines matched so far give. */
type Data = { file?: string; location?: string; line?: string; column?: string; endLine?: string; endColumn?: string; severity?: string; code?: string; message?: string; kind?: string }

const FIELDS = ["file", "location", "line", "column", "endLine", "endColumn", "severity", "code", "message"] as const

/** A matcher ready to read lines. */
export class Matcher {
  readonly owner: string
  private readonly patterns: Pattern[]
  private readonly begins: RegExp | null
  private readonly ends: RegExp | null
  /** For a watcher: a run is going on. */
  active: boolean
  /** The pattern the next line should match, with what the earlier gave. */
  private state: { index: number; data: Data } | null = null

  constructor(
    private readonly def: MatcherDef & { owner: string },
    patterns: PatternDef[],
    private readonly root: string,
  ) {
    this.owner = def.owner
    this.patterns = patterns.map((p) => ({ ...p, re: new RegExp(p.regexp) }))
    const background = def.background ?? def.watching
    const regex = (p: BackgroundPattern | undefined) => (p === undefined ? null : new RegExp(typeof p === "string" ? p : p.regexp))
    this.begins = regex(background?.beginsPattern)
    this.ends = regex(background?.endsPattern)
    this.active = !!background?.activeBegin
  }

  /** It tells when a watcher's run begins and ends. */
  get watches(): boolean {
    return this.begins !== null || this.ends !== null
  }

  /** One output line, without its line break. */
  line(text: string): { problem?: FoundProblem; begin?: boolean; end?: boolean } {
    if (this.begins?.test(text)) {
      this.active = true
      this.state = null
      return { begin: true }
    }
    if (this.ends?.test(text)) {
      this.active = false
      this.state = null
      return { end: true }
    }
    return { problem: this.match(text) ?? undefined }
  }

  private match(text: string): FoundProblem | null {
    const last = this.patterns.length - 1
    if (this.state) {
      const { index, data } = this.state
      const pattern = this.patterns[index]!
      const m = pattern.re.exec(text)
      if (m) {
        fill(data, pattern, m)
        if (index < last) {
          this.state.index++
          return null
        }
        const problem = this.problem({ ...data })
        if (pattern.loop) {
          // The next line may be another problem of the same file.
          for (const f of FIELDS) if (pattern[f] !== undefined) delete data[f]
        } else {
          this.state = null
        }
        return problem
      }
      this.state = null
    }
    const first = this.patterns[0]
    const m = first?.re.exec(text)
    if (!first || !m) return null
    const data: Data = {}
    fill(data, first, m)
    if (last === 0) return this.problem(data)
    this.state = { index: 1, data }
    return null
  }

  private problem(data: Data): FoundProblem | null {
    if (!data.file || data.message === undefined) return null
    const n = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : undefined)
    let [line, column, endLine, endColumn] = [n(data.line), n(data.column), n(data.endLine), n(data.endColumn)]
    if (data.location) {
      const parts = data.location.split(",").map(Number)
      ;[line, column, endLine, endColumn] = [parts[0], parts[1], parts[2], parts[3]]
    }
    const wholeFile = data.kind === "file" || line === undefined
    const startLine = wholeFile ? 0 : line! - 1
    const startChar = column === undefined || wholeFile ? 0 : column - 1
    const endChar = endColumn !== undefined ? endColumn - 1 : column === undefined || wholeFile ? 1_000_000 : startChar
    const diagnostic: ExternalDiagnostic = {
      range: { start: { line: startLine, character: startChar }, end: { line: endLine !== undefined ? endLine - 1 : startLine, character: endChar } },
      severity: severityOf(data.severity, this.def.severity),
      message: data.message,
    }
    const source = this.def.source ?? this.def.owner
    if (source) diagnostic.source = source
    if (data.code) diagnostic.code = data.code
    return { path: this.resolve(data.file), diagnostic }
  }

  /** A file name as the matcher's `fileLocation` says to read it. */
  private resolve(file: string): string {
    const location = this.def.fileLocation ?? "relative"
    const [how, base] = Array.isArray(location) ? [location[0], location[1]] : [location, undefined]
    const folder = (base ?? "${workspaceFolder}").replace(/\$\{(workspaceFolder|workspaceRoot)\}/g, this.root)
    const absolute = file.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(file)
    if (how === "absolute" || absolute) return file
    return joinPath(folder, file)
  }
}

function fill(data: Data, pattern: PatternDef, m: RegExpExecArray): void {
  for (const f of FIELDS) {
    const group = pattern[f]
    if (group === undefined) continue
    const value = m[group]
    if (value !== undefined && (f !== "message" || data.message === undefined || value !== "")) data[f] = f === "message" ? value : value.trim()
  }
  if (pattern.kind) data.kind = pattern.kind
}

/** VS Code's severity number: 0 error, 1 warning, 2 information, 3 hint. */
function severityOf(text: string | undefined, fallback: string | undefined): number {
  const word = (text ?? "").toLowerCase()
  if (word.includes("error") || word === "e") return 0
  if (word.startsWith("warn") || word === "w") return 1
  if (word.startsWith("info") || word === "i" || word === "note") return 2
  if (word === "hint") return 3
  // A word it does not know, or none: the matcher's severity, as VS Code.
  return fallback === undefined ? 0 : severityOf(fallback, undefined)
}

function joinPath(folder: string, file: string): string {
  const parts: string[] = []
  for (const part of `${folder}/${file}`.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

/** Named matchers: the built-ins and what extensions add. */
export class MatcherRegistry {
  private readonly matchers = new Map<string, MatcherDef>(Object.entries(BUILT_IN))
  private readonly patterns = new Map<string, PatternDef[]>(Object.entries(PATTERNS))

  /** An extension's `problemMatchers` and `problemPatterns` entry. */
  addMatcher(name: string, def: MatcherDef): void {
    this.matchers.set(name.startsWith("$") ? name : `$${name}`, def)
  }

  addPattern(name: string, pattern: PatternDef | PatternDef[]): void {
    this.patterns.set(name.startsWith("$") ? name : `$${name}`, Array.isArray(pattern) ? pattern : [pattern])
  }

  /** The matchers of a task's `problemMatcher` list. Unknown names and
   * bad regular expressions are errors; the rest still match. */
  compile(values: unknown[], root: string): { matchers: Matcher[]; errors: string[] } {
    const matchers: Matcher[] = []
    const errors: string[] = []
    for (const value of values) {
      try {
        matchers.push(this.compileOne(value, root))
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    return { matchers, errors }
  }

  private compileOne(value: unknown, root: string): Matcher {
    const def = this.definition(value, 0)
    const patterns = this.patternsOf(def.pattern)
    if (patterns.length === 0) throw new Error(t("The problem matcher {0} has no pattern.", typeof value === "string" ? value : (def.owner ?? "")))
    return new Matcher({ ...def, owner: def.owner ?? "external" }, patterns, root)
  }

  /** A matcher with its `base` filled in. */
  private definition(value: unknown, depth: number): MatcherDef {
    if (depth > 8) throw new Error(t("A problem matcher's base names itself."))
    if (typeof value === "string") {
      const named = this.matchers.get(value)
      if (!named) throw new Error(t("There is no problem matcher {0}.", value))
      return this.definition(named, depth + 1)
    }
    if (!value || typeof value !== "object") throw new Error(t("A problem matcher must be a name or an object."))
    const def = value as MatcherDef
    if (!def.base) return def
    const base = this.definition(def.base, depth + 1)
    return { ...base, ...def, base: undefined }
  }

  private patternsOf(pattern: MatcherDef["pattern"]): PatternDef[] {
    if (pattern === undefined) return []
    if (typeof pattern === "string") {
      const named = this.patterns.get(pattern)
      if (!named) throw new Error(t("There is no problem pattern {0}.", pattern))
      return named
    }
    const list = Array.isArray(pattern) ? pattern : [pattern]
    for (const p of list) {
      if (typeof p?.regexp !== "string") throw new Error(t("A problem pattern has no regexp."))
      new RegExp(p.regexp)
    }
    // A lone pattern that names no groups takes VS Code's defaults.
    if (list.length === 1 && FIELDS.every((f) => list[0]![f] === undefined)) return [{ ...list[0]!, file: 1, line: 2, column: 3, message: 0 }]
    return list
  }
}

/** Terminal output as lines: escape sequences and carriage returns
 * removed, a line that has not ended kept for the next chunk. */
/** The most chars of a line the matchers read. */
export const MAX_LINE = 4096

/** The most chars kept of a line that has not ended: enough for the
 * escape sequences of `MAX_LINE` chars of text. */
const MAX_REST = 4 * MAX_LINE

/** Splits output into clean lines of at most `MAX_LINE` chars. Each chunk
 * costs about its own length: of a line that has not ended only what a
 * carriage return did not start over is kept, and at most `MAX_REST`. */
export class OutputLines {
  private rest = ""

  push(data: string): string[] {
    const lines = (this.rest + data).split("\n")
    this.rest = unended(lines.pop() ?? "")
    return lines.map(line)
  }

  /** The last line, when the output ends without a line break. */
  end(): string[] {
    const rest = this.rest
    this.rest = ""
    return rest === "" ? [] : [line(rest)]
  }
}

/** What a line that has not ended shows from: after the last carriage
 * return, but one at its end may be half a CRLF, so it stays. */
function unended(text: string): string {
  const at = text.lastIndexOf("\r", text.length - 2)
  const shown = at < 0 ? text : text.slice(at + 1)
  return shown.length > MAX_REST ? shown.slice(0, MAX_REST) : shown
}

function line(text: string): string {
  const plain = clean(text)
  return plain.length > MAX_LINE ? plain.slice(0, MAX_LINE) : plain
}

/** A line without terminal escape sequences, as a person reads it. */
export function clean(line: string): string {
  const plain = line
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
  // A carriage return starts the line over: what follows the last one
  // shows. The one of a CRLF line break ends it.
  const body = plain.endsWith("\r") ? plain.slice(0, -1) : plain
  return body.slice(body.lastIndexOf("\r") + 1)
}
