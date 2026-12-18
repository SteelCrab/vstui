// `when` clauses, VS Code's context key expressions: keys, `!`, `&&`, `||`,
// `==`, `!=`, `<`, `>`, `=~` regex, `in`, `not in`, parentheses, string,
// number and boolean literals. Unknown keys are undefined, so false.

import { t } from "./l10n"

export type When =
  | { type: "true" }
  | { type: "false" }
  | { type: "key"; key: string }
  | { type: "not"; expr: When }
  | { type: "and"; exprs: When[] }
  | { type: "or"; exprs: When[] }
  | { type: "equals"; key: string; value: string | boolean; negate: boolean }
  | { type: "compare"; key: string; op: "<" | "<=" | ">" | ">="; value: number }
  | { type: "regex"; key: string; regex: RegExp }
  | { type: "in"; key: string; list: string; negate: boolean }

/** The longest clause read, and how deep `(` and `!` may nest in one: a
 * clause from an extension's manifest is data, and must not hang the
 * window or overflow the stack. VS Code's own clauses are far smaller. */
export const MAX_WHEN_LENGTH = 10_000
export const MAX_WHEN_DEPTH = 64

/** The palette's clause for an editor action. VS Code lists one only while
 * a text editor is active (its quick access asks the active code editor);
 * vstui sets `editorLangId` only then (workbench-keys.ts). */
export const TEXT_EDITOR = "editorLangId"

type Token = { kind: "op"; text: string } | { kind: "word"; text: string } | { kind: "string"; text: string } | { kind: "regex"; regex: RegExp }

const OPS = ["===", "!==", "==", "!=", "=~", "<=", ">=", "&&", "||", "<", ">", "!", "(", ")"]

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1)
      if (end < 0) throw new Error(t("a string does not end"))
      tokens.push({ kind: "string", text: text.slice(i + 1, end) })
      i = end + 1
      continue
    }
    const last = tokens.at(-1)
    if (c === "/" && last?.kind === "op" && last.text === "=~") {
      // The pattern ends at the next unescaped slash; flags follow.
      let end = i + 1
      while (end < text.length && text[end] !== "/") end += text[end] === "\\" ? 2 : 1
      if (end >= text.length) throw new Error(t("a regular expression does not end"))
      const flags = /^[a-z]*/.exec(text.slice(end + 1))![0]
      tokens.push({ kind: "regex", regex: new RegExp(text.slice(i + 1, end), flags) })
      i = end + 1 + flags.length
      continue
    }
    const op = OPS.find((o) => text.startsWith(o, i))
    if (op) {
      tokens.push({ kind: "op", text: op })
      i += op.length
      continue
    }
    const word = /^[^\s()!=<>&|'"~]+/.exec(text.slice(i))
    if (!word) throw new Error(t("unexpected '{0}'", c))
    tokens.push({ kind: "word", text: word[0] })
    i += word[0].length
  }
  return tokens
}

class Parser {
  private at = 0
  /** The `(` and `!` around the token read now. */
  private depth = 0
  constructor(private readonly tokens: Token[]) {}

  /** Parses what one more `(` or `!` encloses. */
  private nested(parse: () => When): When {
    if (++this.depth > MAX_WHEN_DEPTH) throw new Error(t("the clause nests too deep"))
    const expr = parse()
    this.depth--
    return expr
  }

  parse(): When {
    const expr = this.or()
    const rest = this.tokens[this.at]
    if (rest) throw new Error(t("unexpected {0}", describe(rest)))
    return expr
  }

  private peek(text: string): boolean {
    const tok = this.tokens[this.at]
    return tok?.kind === "op" && tok.text === text
  }

  private or(): When {
    const exprs = [this.and()]
    while (this.peek("||")) {
      this.at++
      exprs.push(this.and())
    }
    return exprs.length === 1 ? exprs[0]! : { type: "or", exprs }
  }

  private and(): When {
    const exprs = [this.unary()]
    while (this.peek("&&")) {
      this.at++
      exprs.push(this.unary())
    }
    return exprs.length === 1 ? exprs[0]! : { type: "and", exprs }
  }

  private unary(): When {
    if (this.peek("!")) {
      this.at++
      return { type: "not", expr: this.nested(() => this.unary()) }
    }
    return this.primary()
  }

  private primary(): When {
    const tok = this.tokens[this.at++]
    if (!tok) throw new Error(t("the clause ends too soon"))
    if (tok.kind === "op" && tok.text === "(") {
      const expr = this.nested(() => this.or())
      if (!this.peek(")")) throw new Error(t("a ( is not closed"))
      this.at++
      return expr
    }
    if (tok.kind !== "word") throw new Error(t("unexpected {0}", describe(tok)))
    if (tok.text === "true") return { type: "true" }
    if (tok.text === "false") return { type: "false" }
    return this.comparison(tok.text)
  }

  /** What follows a key: an operator and its value, or nothing. */
  private comparison(key: string): When {
    const tok = this.tokens[this.at]
    if (tok?.kind === "word" && (tok.text === "in" || tok.text === "not")) {
      const negate = tok.text === "not"
      this.at++
      if (negate && !this.word("in")) throw new Error(t("expected 'in' after 'not'"))
      return { type: "in", key, list: this.value(() => t("a key after 'in'")), negate }
    }
    if (tok?.kind !== "op") return { type: "key", key }
    switch (tok.text) {
      case "==":
      case "===":
      case "!=":
      case "!==": {
        this.at++
        const text = this.value(() => t("a value after '{0}'", tok.text))
        const value = text === "true" ? true : text === "false" ? false : text
        return { type: "equals", key, value, negate: tok.text.startsWith("!") }
      }
      case "<":
      case "<=":
      case ">":
      case ">=": {
        this.at++
        const value = Number(this.value(() => t("a number after '{0}'", tok.text)))
        if (!Number.isFinite(value)) throw new Error(t("expected a number after '{0}'", tok.text))
        return { type: "compare", key, op: tok.text, value }
      }
      case "=~": {
        this.at++
        const r = this.tokens[this.at++]
        if (r?.kind !== "regex") throw new Error(t("expected /regex/ after '=~'"))
        return { type: "regex", key, regex: r.regex }
      }
    }
    return { type: "key", key }
  }

  private word(text: string): boolean {
    const tok = this.tokens[this.at]
    if (tok?.kind !== "word" || tok.text !== text) return false
    this.at++
    return true
  }

  /** The next word or string; `what` names it for the error. */
  private value(what: () => string): string {
    const tok = this.tokens[this.at++]
    if (tok?.kind === "word" || tok?.kind === "string") return tok.text
    throw new Error(t("expected {0}", what()))
  }
}

function describe(tok: Token): string {
  return tok.kind === "regex" ? t("a regular expression") : `'${tok.text}'`
}

/** A clause, or why it is not one. */
export function parseWhen(text: string): { when: When } | { error: string } {
  if (text.length > MAX_WHEN_LENGTH) return { error: t("the clause is too long") }
  try {
    return { when: new Parser(tokenize(text)).parse() }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/** Whether a clause holds; `get` gives a context key's value. */
export function evaluate(when: When, get: (key: string) => unknown): boolean {
  switch (when.type) {
    case "true":
      return true
    case "false":
      return false
    case "key":
      return !!get(when.key)
    case "not":
      return !evaluate(when.expr, get)
    case "and":
      return when.exprs.every((e) => evaluate(e, get))
    case "or":
      return when.exprs.some((e) => evaluate(e, get))
    case "equals": {
      const value = get(when.key)
      const equal = typeof when.value === "boolean" ? value === when.value : value !== undefined && value !== null && String(value) === when.value
      return equal !== when.negate
    }
    case "compare": {
      const value = Number(get(when.key))
      if (!Number.isFinite(value)) return false
      if (when.op === "<") return value < when.value
      if (when.op === "<=") return value <= when.value
      if (when.op === ">") return value > when.value
      return value >= when.value
    }
    case "regex": {
      const value = get(when.key)
      return typeof value === "string" && when.regex.test(value)
    }
    case "in": {
      const value = get(when.key)
      const list = get(when.list)
      const found =
        Array.isArray(list) ? list.includes(value) : typeof list === "object" && list !== null && typeof value === "string" ? value in list : false
      return found !== when.negate
    }
  }
}
