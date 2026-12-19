// Keep provider objects in the host. The UI gets plain data and a short-lived
// list id so resolve calls go back to the provider that created the item.
import type { CharRange, CodeActionItem, HighlightItem, Markup, SignatureHelpResult } from "@vstui/protocol"
import type { WorkspaceSymbol } from "../language-providers"
import { plainName } from "../symbols"
import type { ExtensionHost, HostPeer, Provider } from "./host"
import type { ActionData, HostMethods, ProviderContext } from "./protocol"
import { toChange, toSelection, type HostDocument } from "./vscode/documents"
import {
  CancellationTokenSource, CodeActionKind, Position, Range, type CodeAction, type Diagnostic, type DocumentHighlight,
  type MarkdownString, type SelectionRange, type SignatureHelp, type SymbolInformation, type TextEdit, type WorkspaceEdit,
} from "./vscode/types"

type Token = CancellationTokenSource["token"]
type Answer<T> = T | undefined | null | PromiseLike<T | undefined | null>
type Command = NonNullable<CodeAction["command"]>
type Action = CodeAction | Command
type ActionProvider = {
  provideCodeActions(doc: HostDocument, range: Range, context: unknown, token: Token): Answer<Action[]>
  resolveCodeAction?(action: CodeAction, token: Token): Answer<CodeAction>
}
type SymbolProvider = {
  provideWorkspaceSymbols(query: string, token: Token): Answer<SymbolInformation[]>
  resolveWorkspaceSymbol?(symbol: SymbolInformation, token: Token): Answer<SymbolInformation>
}

function toChars(doc: HostDocument, range: Range): CharRange {
  const { start, end } = doc.validateRange(range)
  return {
    startLine: start.line, start: [...doc.lineAt(start.line).text.slice(0, start.character)].length,
    endLine: end.line, end: [...doc.lineAt(end.line).text.slice(0, end.character)].length,
  }
}

function toRange(doc: HostDocument, r: CharRange): Range {
  const at = (line: number, col: number) => line >= doc.lineCount
    ? doc.positionAt(doc.text.length)
    : new Position(line, [...doc.lineAt(line).text].slice(0, col).join("").length)
  return new Range(at(r.startLine, r.start), at(r.endLine, r.end))
}

function markup(value?: string | MarkdownString): Markup | undefined {
  const text = typeof value === "string" ? value : value?.value
  if (!text) return
  return { text: text.slice(0, 8192).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " "), markdown: typeof value !== "string" }
}

function signatures(help: SignatureHelp): SignatureHelpResult {
  const signatures = help.signatures.slice(0, 100).map(s => {
    const label = plainName(s.label)
    let offset = 0
    const parameters = (s.parameters ?? []).slice(0, 100).map(p => {
      const start = typeof p.label === "string" ? label.indexOf(p.label, offset) : p.label[0]
      const end = typeof p.label === "string" ? start + p.label.length : p.label[1]
      if (start >= 0) offset = end
      const chars = (at: number) => start < 0 ? 0 : [...label.slice(0, at)].length
      return { start: chars(start), end: chars(end), documentation: markup(p.documentation) }
    })
    return { label, parameters, documentation: markup(s.documentation), activeParameter: s.activeParameter }
  })
  return { signatures, activeSignature: help.activeSignature ?? 0, activeParameter: help.activeParameter }
}

function workspaceEdit(edit: WorkspaceEdit) {
  const documentChanges: unknown[] = edit.operations.map(op => op.kind === "rename"
    ? { kind: op.kind, oldUri: op.from.toString(), newUri: op.to.toString(), options: op.options }
    : { kind: op.kind, uri: op.uri.toString(), options: op.options })
  for (const [uri, edits] of edit.entries()) {
    documentChanges.push({ textDocument: { uri: uri.toString() }, edits: edits.map(({ range, newText }) => ({ range, newText })) })
  }
  return { documentChanges }
}

type SavedAction = { entry: Provider; action: Action; item: CodeActionItem; resolved?: ActionData }
type SavedSymbol = { entry: Provider; symbol: SymbolInformation; item: WorkspaceSymbol }

export class EditorProviders {
  private seq = 0
  private actions = new Map<number, SavedAction[]>()
  private symbols = new Map<number, SavedSymbol[]>()
  private pending = new Map<string, CancellationTokenSource>()

  constructor(private readonly host: ExtensionHost) {}

  register(ui: HostPeer): void {
    ui.handle("languages/codeActions", p => this.codeActions(p))
    ui.handle("languages/resolveAction", p => this.resolveAction(p.resultId, p.index))
    ui.handle("languages/signatureHelp", p => this.signatureHelp(p))
    ui.handle("languages/highlights", p => this.highlights(p))
    ui.handle("languages/selections", p => this.selections(p))
    ui.handle("languages/format", p => this.format(p))
    ui.handle("languages/workspaceSymbols", p => this.workspaceSymbols(p.query))
    ui.handle("languages/resolveSymbol", p => this.resolveSymbol(p.resultId, p.index))
  }

  private keep<T>(map: Map<number, T[]>, list: T[]): number {
    const id = ++this.seq
    map.set(id, list)
    if (map.size > 8) map.delete(map.keys().next().value!)
    return id
  }

  private async ask<T>(key: string, providers: Provider[], run: (entry: Provider, token: Token) => Promise<T | undefined>): Promise<T[]> {
    this.pending.get(key)?.cancel()
    const source = new CancellationTokenSource()
    this.pending.set(key, source)
    try {
      const results = await Promise.all(providers.map(entry => this.host.runProvider(entry, () => run(entry, source.token))))
      return source.token.isCancellationRequested ? [] : results.flatMap(value => value === undefined ? [] : [value])
    } finally {
      if (this.pending.get(key) === source) this.pending.delete(key)
      source.dispose()
    }
  }

  private async document<T>(kind: string, p: ProviderContext, run: (entry: Provider, doc: HostDocument, token: Token) => Promise<T | undefined>): Promise<T[]> {
    await this.host.synced()
    const doc = this.host.documents.get(p.uri)
    if (!doc || !p.selections.length) return []
    return this.ask(kind + ":" + p.uri, this.host.providersFor(kind, doc), (entry, token) => run(entry, doc, token))
  }

  private async codeActions(p: HostMethods["languages/codeActions"]["params"]) {
    const groups = await this.document("codeactions", p, async (entry, doc, token) => {
      const range = p.range ? toRange(doc, p.range) : toSelection(p.selections[0]!)
      const only = p.only?.[0] ? new CodeActionKind(p.only[0]) : undefined
      const diagnostics = (this.host.api.languages.getDiagnostics(doc.uri) as Diagnostic[]).filter(d => range.intersection(d.range))
      const context = { diagnostics, only, triggerKind: p.trigger === "auto" ? 2 : 1 }
      const list = await (entry.provider as ActionProvider).provideCodeActions(doc, range, context, token)
      return (list ?? []).slice(0, 1000).flatMap((action): SavedAction[] => {
        const a = action as CodeAction
        if (!action?.title || (only && (!a.kind || !only.contains(a.kind)))) return []
        const item = { title: plainName(a.title), preferred: !!a.isPreferred, kind: a.kind?.value, disabled: a.disabled && plainName(a.disabled.reason) }
        return [{ entry, item, action }]
      })
    })
    const list = groups.flat().slice(0, 1000)
    return { resultId: this.keep(this.actions, list), actions: list.map(a => a.item) }
  }

  private async resolveAction(id: number, index: number): Promise<ActionData | null> {
    const saved = this.actions.get(id)?.[index]
    if (!saved || saved.item.disabled || !this.host.providers.has(saved.entry)) return null
    if (saved.resolved) return saved.resolved
    const p = saved.entry.provider as ActionProvider
    const [result] = await this.ask("resolveAction", [saved.entry], async (_, token) => {
      let action = saved.action as CodeAction
      if (typeof action.command !== "string" && !action.edit && p.resolveCodeAction) action = await p.resolveCodeAction(action, token) ?? action
      if (action.disabled) return
      const cmd = typeof action.command === "string" ? saved.action as Command : action.command
      const command = cmd && { command: cmd.command, arguments: cmd.arguments ?? [] }
      return { edit: action.edit && workspaceEdit(action.edit), command }
    })
    saved.resolved = result
    return result ?? null
  }

  private async signatureHelp(p: HostMethods["languages/signatureHelp"]["params"]) {
    type Provider = { provideSignatureHelp(...args: unknown[]): Answer<SignatureHelp> }
    const results = await this.document("signaturehelp", p, async (entry, doc, token) => {
      const trigger = p.triggerCharacter && entry.values.includes(p.triggerCharacter)
      if (!p.retrigger && p.triggerCharacter && !trigger) return
      const context = { triggerKind: trigger ? 2 : p.retrigger ? 3 : 1, triggerCharacter: trigger ? p.triggerCharacter : undefined, isRetrigger: p.retrigger }
      const help = await (entry.provider as Provider).provideSignatureHelp(doc, toSelection(p.selections[0]!).active, token, context)
      if (help?.signatures.length) return signatures(help)
    })
    return results[0] ?? null
  }

  private async highlights(p: ProviderContext) {
    type Provider = { provideDocumentHighlights(...args: unknown[]): Answer<DocumentHighlight[]> }
    const results = await this.document("documenthighlight", p, async (entry, doc, token) => {
      const list = await (entry.provider as Provider).provideDocumentHighlights(doc, toSelection(p.selections[0]!).active, token)
      return list?.slice(0, 10000).map((h): HighlightItem => ({
        range: toChars(doc, h.range), kind: h.kind === 2 ? "write" : h.kind === 1 ? "read" : "text",
      }))
    })
    return results[0] ?? null
  }

  private async selections(p: ProviderContext) {
    type Provider = { provideSelectionRanges(...args: unknown[]): Answer<SelectionRange[]> }
    const results = await this.document("selectionrange", p, async (entry, doc, token) => {
      const selections = p.selections.map(toSelection)
      const list = await (entry.provider as Provider).provideSelectionRanges(doc, selections.map(s => s.active), token)
      if (list?.length !== selections.length) return
      const ranges = selections.map((selection, i) => {
        const chain: CharRange[] = []
        let inner: Range = selection
        let node = list[i]
        for (let depth = 0; node && depth < 100; depth++, node = node.parent) {
          const outer = doc.validateRange(node.range)
          if (!outer.contains(inner) || outer.isEqual(inner)) continue
          chain.push(toChars(doc, outer))
          inner = outer
        }
        return chain
      })
      return { selections: selections.map(s => toChars(doc, s)), ranges }
    })
    return results[0] ?? null
  }

  private async format(p: HostMethods["languages/format"]["params"]) {
    type Provider = {
      provideOnTypeFormattingEdits(...args: unknown[]): Answer<TextEdit[]>
      provideDocumentRangeFormattingEdits(...args: unknown[]): Answer<TextEdit[]>
    }
    const kind = p.ch ? "ontypeformattingedit" : "documentrangeformattingedit"
    const results = await this.document(kind, p, async (entry, doc, token) => {
      const selection = toSelection(p.selections[0]!)
      const range = p.range ? toRange(doc, p.range) : selection.isEmpty ? doc.lineAt(selection.active).range : selection
      const provider = entry.provider as Provider
      if (p.ch && !entry.values.includes(p.ch)) return
      const options = this.host.editorOptions()
      const edits = p.ch ? await provider.provideOnTypeFormattingEdits(doc, selection.active, p.ch, options, token)
        : await provider.provideDocumentRangeFormattingEdits(doc, range, options, token)
      return edits?.map(e => toChange(doc, e))
    })
    return results[0] ?? null
  }

  private symbolItem(symbol: SymbolInformation, resolve: boolean): WorkspaceSymbol | null {
    const { uri, range } = symbol.location
    if (uri.scheme !== "file") return null
    const line = range?.start.line ?? 0
    const start = range?.start.character ?? 0
    const end = range && range.end.line === line ? range.end.character : start
    return {
      name: plainName(symbol.name), container: plainName(symbol.containerName ?? ""), kind: symbol.kind + 1,
      path: uri.fsPath, line, start, end, encoding: "utf16", resolve,
    }
  }

  private async workspaceSymbols(query: string) {
    const providers = [...this.host.providers].filter(p => p.kind === "workspacesymbol")
    const groups = await this.ask("workspaceSymbols", providers, async (entry, token) => {
      const provider = entry.provider as SymbolProvider
      const list = await provider.provideWorkspaceSymbols(query, token)
      return (list ?? []).slice(0, 1000).flatMap(symbol => {
        const item = this.symbolItem(symbol, !!provider.resolveWorkspaceSymbol)
        return item ? [{ entry, item, symbol }] : []
      })
    })
    const list = groups.flat().slice(0, 1000)
    return { resultId: this.keep(this.symbols, list), symbols: list.map(s => s.item) }
  }

  private async resolveSymbol(id: number, index: number) {
    const saved = this.symbols.get(id)?.[index]
    if (!saved || !this.host.providers.has(saved.entry)) return null
    const [item] = await this.ask("resolveSymbol", [saved.entry], async (entry, token) => {
      const symbol = await (entry.provider as SymbolProvider).resolveWorkspaceSymbol?.(saved.symbol, token)
      return symbol && this.symbolItem(symbol, false)
    })
    return item ?? null
  }
}
