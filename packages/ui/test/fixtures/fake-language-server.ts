// A small language server for the end-to-end tests, over stdin and stdout
// with LSP's Content-Length framing. It knows words, not a language:
// - every "bad" is an error;
// - `fn NAME` defines NAME: F12 on NAME goes there, symbols list them
//   (a symbol's range ends at the `}` that closes its `{`);
// - folding ranges: a `{` to the line before its `}`, and runs of `//`
//   lines (comments);
// - completion offers `target_fn`, which adds `use lib;` at the top;
// - rename renames every NAME in the document;
// - formatting turns runs of spaces into one space.

export {}

type Position = { line: number; character: number }
type Range = { start: Position; end: Position }
type Message = { id?: number | string; method?: string; params?: any }

const docs = new Map<string, string>()

function send(message: object): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }))
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
}

const lines = (text: string) => text.split("\n")
const range = (line: number, start: number, end: number): Range => ({
  start: { line, character: start },
  end: { line, character: end },
})

/** Every whole-word occurrence of `word`. */
function occurrences(text: string, word: string): Range[] {
  const found: Range[] = []
  lines(text).forEach((l, line) => {
    for (const m of l.matchAll(new RegExp(`\\b${word}\\b`, "g"))) found.push(range(line, m.index!, m.index! + word.length))
  })
  return found
}

function wordAt(text: string, p: Position): { word: string; range: Range } | null {
  const l = lines(text)[p.line] ?? ""
  for (const m of l.matchAll(/\w+/g)) {
    if (m.index! <= p.character && p.character <= m.index! + m[0].length) {
      return { word: m[0], range: range(p.line, m.index!, m.index! + m[0].length) }
    }
  }
  return null
}

function publish(uri: string): void {
  const diagnostics = occurrences(docs.get(uri) ?? "", "bad").map((r) => ({ range: r, severity: 1, message: "bad word", source: "fake" }))
  send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics } })
}

function definitions(text: string): { name: string; range: Range }[] {
  const found: { name: string; range: Range }[] = []
  lines(text).forEach((l, line) => {
    for (const m of l.matchAll(/\bfn (\w+)/g)) found.push({ name: m[1]!, range: range(line, m.index! + 3, m.index! + 3 + m[1]!.length) })
  })
  return found
}

/** The line of the `}` that closes the first `{` of `line`; `line` without one. */
function closing(all: string[], line: number): number {
  let depth = 0
  for (let l = line; l < all.length; l++) {
    for (const c of all[l]!.slice(l === line ? all[l]!.indexOf("{") : 0)) {
      if (c === "{") depth++
      else if (c === "}" && --depth === 0) return l
    }
    if (l === line && depth === 0) return line
  }
  return all.length - 1
}

function foldingRanges(text: string): { startLine: number; endLine: number; kind?: string }[] {
  const all = lines(text)
  const found: { startLine: number; endLine: number; kind?: string }[] = []
  all.forEach((l, line) => {
    if (l.includes("{")) {
      const end = closing(all, line) - 1
      if (end > line) found.push({ startLine: line, endLine: end })
    }
    const comment = (n: number) => all[n]?.trim().startsWith("//") ?? false
    if (comment(line) && !comment(line - 1)) {
      let end = line
      while (comment(end + 1)) end++
      if (end > line) found.push({ startLine: line, endLine: end, kind: "comment" })
    }
  })
  return found
}

function answer(m: Message): unknown {
  const p = m.params
  const uri: string = p?.textDocument?.uri ?? ""
  const text = docs.get(uri) ?? ""
  switch (m.method) {
    case "initialize":
      return {
        capabilities: {
          textDocumentSync: 1,
          hoverProvider: true,
          definitionProvider: true,
          referencesProvider: true,
          completionProvider: { triggerCharacters: ["."] },
          renameProvider: { prepareProvider: true },
          documentFormattingProvider: true,
          documentSymbolProvider: true,
          foldingRangeProvider: true,
          codeActionProvider: { codeActionKinds: ["quickfix", "source.organizeImports"] },
          signatureHelpProvider: { triggerCharacters: ["(", ","] },
          documentHighlightProvider: true,
          workspaceSymbolProvider: true,
          selectionRangeProvider: true,
          documentRangeFormattingProvider: true,
          documentOnTypeFormattingProvider: { firstTriggerCharacter: ";" },
        },
      }
    case "textDocument/hover": {
      const w = wordAt(text, p.position)
      return w ? { contents: { kind: "markdown", value: `\`\`\`rust\nfn ${w.word}()\n\`\`\`\n\nThe **${w.word}** word.` } } : null
    }
    case "textDocument/definition": {
      const w = wordAt(text, p.position)
      const d = w && definitions(text).find((d) => d.name === w.word)
      return d ? { uri, range: d.range } : null
    }
    case "textDocument/references": {
      const w = wordAt(text, p.position)
      return w ? occurrences(text, w.word).map((r) => ({ uri, range: r })) : []
    }
    case "textDocument/completion":
      return {
        isIncomplete: false,
        items: [
          { label: "target_fn", kind: 3, detail: "fn()", insertText: "target_fn()", additionalTextEdits: [{ range: range(0, 0, 0), newText: "use lib;\n" }] },
          { label: "other", kind: 6 },
        ],
      }
    case "textDocument/prepareRename":
      return wordAt(text, p.position)?.range ?? null
    case "textDocument/rename": {
      const w = wordAt(text, p.position)
      if (!w) return null
      return { changes: { [uri]: occurrences(text, w.word).map((r) => ({ range: r, newText: p.newName })) } }
    }
    case "textDocument/codeAction": {
      const change = (kind: string, title: string, r: Range, newText: string) => ({
        title, kind, isPreferred: true, edit: { changes: { [uri]: [{ range: r, newText }] } },
      })
      if (p.context.only?.includes("source.organizeImports")) return [change("source.organizeImports", "Sort imports", range(0, 0, 0), "use  sorted;\n")]
      return p.context.diagnostics.map((d: { range: Range }) => change("quickfix", "Replace bad word", d.range, "good"))
    }
    case "textDocument/signatureHelp": {
      const before = lines(text)[p.position.line]!.slice(0, p.position.character)
      if (before.lastIndexOf("(") <= before.lastIndexOf(")")) return null
      const parameters = ["first", "second"].map((label) => ({ label, documentation: label + " argument" }))
      return { signatures: [{ label: "add(first, second)", parameters }], activeParameter: before.includes(",") ? 1 : 0 }
    }
    case "textDocument/documentHighlight": {
      const word = wordAt(text, p.position)
      return word ? occurrences(text, word.word).map((range, i) => ({ range, kind: i ? 2 : 3 })) : []
    }
    case "workspace/symbol": {
      const first = docs.keys().next().value
      if (!first || !"external".includes(p.query)) return []
      return [{ name: "external", kind: 12, containerName: "library", location: { uri: new URL("src/lib.rs", first).href, range: range(0, 7, 8) } }]
    }
    case "textDocument/selectionRange":
      return p.positions.map((pos: Position) => ({
        range: wordAt(text, pos)?.range ?? { start: pos, end: pos },
        parent: { range: range(pos.line, 0, lines(text)[pos.line]!.length) },
      }))
    case "textDocument/rangeFormatting": {
      const { start, end } = p.range
      return [{ range: p.range, newText: lines(text)[start.line]!.slice(start.character, end.character).toUpperCase() }]
    }
    case "textDocument/onTypeFormatting":
      return [{ range: { start: p.position, end: p.position }, newText: " formatted" }]
    case "textDocument/formatting": {
      const all = lines(text)
      const whole = { start: { line: 0, character: 0 }, end: { line: all.length - 1, character: all[all.length - 1]!.length } }
      return [{ range: whole, newText: text.replace(/ {2,}/g, " ") }]
    }
    case "textDocument/documentSymbol":
      return definitions(text).map((d) => {
        const end = closing(lines(text), d.range.start.line)
        const whole = { start: { line: d.range.start.line, character: 0 }, end: { line: end, character: (lines(text)[end] ?? "").length } }
        return { name: d.name, kind: 12, range: whole, selectionRange: d.range }
      })
    case "textDocument/foldingRange":
      return foldingRanges(text)
    default:
      return null
  }
}

function handle(m: Message): void {
  switch (m.method) {
    case "textDocument/didOpen":
      docs.set(m.params.textDocument.uri, m.params.textDocument.text)
      return publish(m.params.textDocument.uri)
    case "textDocument/didChange":
      docs.set(m.params.textDocument.uri, m.params.contentChanges.at(-1).text)
      return publish(m.params.textDocument.uri)
    case "exit":
      process.exit(0)
  }
  if (m.id !== undefined && m.method) send({ id: m.id, result: answer(m) })
}

let input = Buffer.alloc(0)
process.stdin.on("data", (chunk: Buffer) => {
  input = Buffer.concat([input, chunk])
  for (;;) {
    const end = input.indexOf("\r\n\r\n")
    if (end < 0) return
    const length = Number(/Content-Length: *(\d+)/i.exec(input.subarray(0, end).toString())?.[1])
    if (input.length < end + 4 + length) return
    const body = input.subarray(end + 4, end + 4 + length).toString()
    input = input.subarray(end + 4 + length)
    handle(JSON.parse(body))
  }
})
process.stdin.on("end", () => process.exit(0))
