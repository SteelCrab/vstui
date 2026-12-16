// `when` clauses, VS Code's context key expressions: keys, `!`, `&&`, `||`,
// `==`, `!=`, `<`, `>`, `=~` regex, `in`, `not in`, parentheses, string,
// number and boolean literals. Unknown keys are undefined, so false.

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
      if (end < 0) throw new Error("a string does not end")
      tokens.push({ kind: "string", text: text.slice(i + 1, end) })
      i = end + 1
      continue
    }
    const last = tokens.at(-1)
    if (c === "/" && last?.kind === "op" && last.text === "=~") {
      // The pattern ends at the next unescaped slash; flags follow.
      let end = i + 1
      while (end < text.length && text[end] !== "/") end += text[end] === "\\" ? 2 : 1
      if (end >= text.length) throw new Error("a regular expression does not end")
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
    if (!word) throw new Error(`unexpected '${c}'`)
    tokens.push({ kind: "word", text: word[0] })
    i += word[0].length
  }
  return tokens
}

class Parser {
  private at = 0
  constructor(private readonly tokens: Token[]) {}

  parse(): When {
    const expr = this.or()
    const rest = this.tokens[this.at]
    if (rest) throw new Error(`unexpected ${describe(rest)}`)
    return expr
  }

  private peek(text: string): boolean {
    const t = this.tokens[this.at]
    return t?.kind === "op" && t.text === text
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
      return { type: "not", expr: this.unary() }
    }
    return this.primary()
  }

  private primary(): When {
    const t = this.tokens[this.at++]
    if (!t) throw new Error("the clause ends too soon")
    if (t.kind === "op" && t.text === "(") {
      const expr = this.or()
      if (!this.peek(")")) throw new Error("a ( is not closed")
      this.at++
      return expr
    }
    if (t.kind !== "word") throw new Error(`unexpected ${describe(t)}`)
    if (t.text === "true") return { type: "true" }
    if (t.text === "false") return { type: "false" }
    return this.comparison(t.text)
  }

  /** What follows a key: an operator and its value, or nothing. */
  private comparison(key: string): When {
    const t = this.tokens[this.at]
    if (t?.kind === "word" && (t.text === "in" || t.text === "not")) {
      const negate = t.text === "not"
      this.at++
      if (negate && !this.word("in")) throw new Error("expected 'in' after 'not'")
      return { type: "in", key, list: this.value("a key after 'in'"), negate }
    }
    if (t?.kind !== "op") return { type: "key", key }
    switch (t.text) {
      case "==":
      case "===":
      case "!=":
      case "!==": {
        this.at++
        const text = this.value(`a value after '${t.text}'`)
        const value = text === "true" ? true : text === "false" ? false : text
        return { type: "equals", key, value, negate: t.text.startsWith("!") }
      }
      case "<":
      case "<=":
      case ">":
      case ">=": {
        this.at++
        const value = Number(this.value(`a number after '${t.text}'`))
        if (!Number.isFinite(value)) throw new Error(`expected a number after '${t.text}'`)
        return { type: "compare", key, op: t.text, value }
      }
      case "=~": {
        this.at++
        const r = this.tokens[this.at++]
        if (r?.kind !== "regex") throw new Error("expected /regex/ after '=~'")
        return { type: "regex", key, regex: r.regex }
      }
    }
    return { type: "key", key }
  }

  private word(text: string): boolean {
    const t = this.tokens[this.at]
    if (t?.kind !== "word" || t.text !== text) return false
    this.at++
    return true
  }

  private value(what: string): string {
    const t = this.tokens[this.at++]
    if (t?.kind === "word" || t?.kind === "string") return t.text
    throw new Error(`expected ${what}`)
  }
}

function describe(t: Token): string {
  return t.kind === "regex" ? "a regular expression" : `'${t.text}'`
}

/** A clause, or why it is not one. */
export function parseWhen(text: string): { when: When } | { error: string } {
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
