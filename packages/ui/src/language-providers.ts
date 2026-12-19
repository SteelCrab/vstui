// Where language features come from. The vstui server's language servers
// are one provider; another source (such as an extension host) can add
// itself as a provider, and its answers merge with the others'.

import type {
  BufferState,
  CellPosition,
  CharRange,
  CodeActionApplyResult,
  CodeActionItem,
  CodeActionTrigger,
  CompletionEntry,
  CompletionResolveResult,
  CompletionResult,
  FoldingRangeItem,
  HighlightItem,
  HoverResult,
  LocationItem,
  LocationKind,
  SignatureHelpResult,
  SymbolItem,
  WorkspaceSymbolItem,
} from "@vstui/protocol"
import type { RpcClient } from "./rpc"
import { cleanSymbols, MAX_FOLDING_RANGES } from "./symbols"

/** VS Code extensions return UTF-16 offsets. Convert them in the target
 * buffer after opening the chosen result, without reading every file. */
export type WorkspaceSymbol = WorkspaceSymbolItem & { encoding?: "utf16" }
export type WorkspaceSymbolList = { resultId: number; symbols: WorkspaceSymbol[] }

export interface LanguageProvider {
  /** The hover at the primary cursor, or at a cell under the mouse. */
  hover?(tab: BufferState, at: CellPosition | null): Promise<HoverResult | null>
  locations?(tab: BufferState, kind: LocationKind): Promise<LocationItem[]>
  /** Completions at the primary cursor; `trigger` is the char just typed
   * that may start them, or `null` when asked for. */
  completion?(tab: BufferState, trigger: string | null): Promise<CompletionResult | null>
  /** Applies item `index` of the list `resultId` to the buffer. */
  /** `clipboard` is for `$CLIPBOARD` in a snippet. */
  applyCompletion?(bufferId: number, resultId: number, index: number, clipboard?: string): Promise<BufferState>
  resolveCompletion?(resultId: number, index: number): Promise<CompletionResolveResult>
  /** The document's symbols in document order, nested by `depth`; `null`
   * when the provider has none for it. */
  documentSymbols?(tab: BufferState): Promise<SymbolItem[] | null>
  /** The ranges that can fold; `null` when the provider has none for it. */
  foldingRanges?(tab: BufferState): Promise<FoldingRangeItem[] | null>
  /** Code actions for a range (the primary selection when not given). */
  codeActions?(tab: BufferState, ask: CodeActionAsk): Promise<{ resultId: number; actions: CodeActionItem[] } | null>
  /** Applies action `index` of the list `resultId`. */
  applyCodeAction?(resultId: number, index: number, allowOutside: boolean): Promise<CodeActionApplyResult>
  /** The signatures of the call at the primary cursor; `null` or none when
   * there is no call there. */
  signatureHelp?(tab: BufferState, ask: SignatureAsk): Promise<SignatureHelpResult | null>
  /** Occurrences of the symbol at the primary cursor; `null` when the
   * provider has none there. */
  documentHighlights?(tab: BufferState): Promise<HighlightItem[] | null>
  /** Symbols of the workspace that match a query. */
  workspaceSymbols?(query: string): Promise<WorkspaceSymbolList | null>
  /** The place of a symbol of the list `resultId` that came without one. */
  resolveWorkspaceSymbol?(resultId: number, index: number): Promise<WorkspaceSymbol | null>
  /** For each selection, the primary one first, the ranges around it from
   * the smallest out; `null` when the provider has none. */
  selectionRanges?(tab: BufferState): Promise<{ selections: CharRange[]; ranges: CharRange[][] } | null>
  /** Formats a range (the primary selection when not given); the new state,
   * or `null` when the provider cannot. */
  formatRange?(tab: BufferState, range: CharRange | null): Promise<BufferState | null>
  /** Formats after `ch` was typed; the new state, or `null` when the
   * provider does not for that char. */
  formatOnType?(tab: BufferState, ch: string): Promise<BufferState | null>
  /** Gives symbols, folding ranges, highlights and selection ranges only
   * when no other provider has any, as Markdown's own, which a Markdown
   * language server's replace. */
  fallback?: boolean
}

export type CodeActionAsk = { trigger: CodeActionTrigger; only?: string[]; range?: CharRange }
export type SignatureAsk = { triggerCharacter?: string; retrigger: boolean; activeSignature?: number }

/** The most code actions in a menu, from all providers. */
export const MAX_CODE_ACTIONS = 1000
/** The most workspace symbols in a list, from all providers. */
export const MAX_WORKSPACE_SYMBOLS = 1000

/** The language servers the vstui server runs. */
export function serverProvider(rpc: RpcClient): LanguageProvider {
  return {
    hover: (tab, at) => rpc.call("language/hover", at ? { bufferId: tab.bufferId, at } : { bufferId: tab.bufferId }),
    locations: async (tab, kind) => (await rpc.call("language/locations", { bufferId: tab.bufferId, kind })).locations,
    completion: (tab, trigger) =>
      rpc.call("language/completion", trigger ? { bufferId: tab.bufferId, triggerCharacter: trigger } : { bufferId: tab.bufferId }),
    applyCompletion: (bufferId, resultId, index, clipboard) =>
      rpc.call("language/completionApply", clipboard === undefined ? { bufferId, resultId, index } : { bufferId, resultId, index, clipboard }),
    resolveCompletion: (resultId, index) => rpc.call("language/completionResolve", { resultId, index }),
    documentSymbols: async (tab) => {
      const { symbols } = await rpc.call("language/symbols", { bufferId: tab.bufferId })
      return symbols.length > 0 ? symbols : null
    },
    foldingRanges: async (tab) => (await rpc.call("language/foldingRanges", { bufferId: tab.bufferId })).ranges,
    codeActions: async (tab, ask) => {
      const result = await rpc.call("language/codeActions", { bufferId: tab.bufferId, ...ask })
      return result.actions.length > 0 ? result : null
    },
    applyCodeAction: (resultId, index, allowOutside) => rpc.call("language/codeActionApply", { resultId, index, allowOutside }),
    signatureHelp: async (tab, ask) => {
      const help = await rpc.call("language/signatureHelp", { bufferId: tab.bufferId, ...ask })
      return help.signatures.length > 0 ? help : null
    },
    documentHighlights: async (tab) => (await rpc.call("language/documentHighlights", { bufferId: tab.bufferId })).highlights,
    workspaceSymbols: async (query) => {
      const result = await rpc.call("language/workspaceSymbols", { query })
      return result.symbols.length > 0 ? result : null
    },
    resolveWorkspaceSymbol: async (resultId, index) => (await rpc.call("language/workspaceSymbolResolve", { resultId, index })).symbol,
    selectionRanges: async (tab) => {
      const result = await rpc.call("language/selectionRanges", { bufferId: tab.bufferId })
      return result.ranges ? { selections: result.selections, ranges: result.ranges } : null
    },
    formatRange: async (tab, range) => {
      const result = await rpc.call("language/formatRange", range ? { bufferId: tab.bufferId, range } : { bufferId: tab.bufferId })
      return result.formatted ? result.state : null
    },
    formatOnType: async (tab, ch) => {
      const result = await rpc.call("language/formatOnType", { bufferId: tab.bufferId, ch })
      return result.formatted ? result.state : null
    },
  }
}

/** What the editor has without a language: VS Code's word highlights and
 * its word, bracket, line and block selection ranges (tree-sitter's nodes
 * where the language has a grammar). Used when no other provider answers. */
export function bufferProvider(rpc: RpcClient): LanguageProvider {
  return {
    fallback: true,
    documentHighlights: async (tab) => (await rpc.call("buffer/wordHighlights", { bufferId: tab.bufferId })).highlights,
    selectionRanges: async (tab) => {
      const result = await rpc.call("buffer/selectionRanges", { bufferId: tab.bufferId })
      return result.ranges ? { selections: result.selections, ranges: result.ranges } : null
    },
  }
}

/** A code action menu made of every provider's actions. */
export type CodeActionSet = {
  actions: CodeActionItem[]
  /** For each action, who gave it and its place in that provider's list. */
  sources: { provider: LanguageProvider; resultId: number; index: number }[]
}

/** Workspace symbols from every provider. */
export type WorkspaceSymbolSet = {
  symbols: WorkspaceSymbol[]
  sources: { provider: LanguageProvider; resultId: number; index: number }[]
}

/** A completion list made of every provider's items. */
export type CompletionSet = {
  result: CompletionResult
  /** For each item, who gave it and its place in that provider's list. */
  sources: { provider: LanguageProvider; resultId: number; index: number }[]
}

export class LanguageProviders {
  private readonly providers: LanguageProvider[] = []
  private nextResult = 1

  add(provider: LanguageProvider): void {
    this.providers.push(provider)
  }

  /** Every provider's hover, one after another. */
  async hover(tab: BufferState, at: CellPosition | null): Promise<HoverResult> {
    const all = await Promise.all(this.providers.map((p) => p.hover?.(tab, at).catch(() => null) ?? null))
    const found = all.filter((h): h is HoverResult => !!h && h.text.trim() !== "")
    return { text: found.map((h) => h.text).join("\n\n---\n\n"), markdown: found.some((h) => h.markdown) }
  }

  async locations(tab: BufferState, kind: LocationKind): Promise<LocationItem[]> {
    const all = await Promise.all(this.providers.map((p) => p.locations?.(tab, kind).catch(() => []) ?? []))
    return all.flat()
  }

  async completion(tab: BufferState, trigger: string | null): Promise<CompletionSet> {
    const items: CompletionEntry[] = []
    const sources: CompletionSet["sources"] = []
    let prefix: string | null = null
    let incomplete = false
    // Every provider is asked at once; the list keeps their order.
    const results = await Promise.all(this.providers.map((p) => p.completion?.(tab, trigger).catch(() => null) ?? null))
    for (const [i, result] of results.entries()) {
      const provider = this.providers[i]!
      if (!result) continue
      prefix ??= result.prefix
      incomplete ||= result.isIncomplete
      result.items.forEach((item, index) => {
        items.push(item)
        sources.push({ provider, resultId: result.resultId, index })
      })
    }
    return { result: { resultId: this.nextResult++, items, isIncomplete: incomplete, prefix: prefix ?? "" }, sources }
  }

  /** Applies item `index` of a merged list; `null` when its provider cannot. */
  async applyCompletion(set: CompletionSet, bufferId: number, index: number, clipboard?: string): Promise<BufferState | null> {
    const source = set.sources[index]
    if (!source?.provider.applyCompletion) return null
    return source.provider.applyCompletion(bufferId, source.resultId, source.index, clipboard)
  }

  /** Every provider's symbols, each provider's in a list of its own, as
   * VS Code's outline shows them in groups; `fallback` ones only when the
   * others have none. They are data: see `cleanSymbols`. */
  async documentSymbols(tab: BufferState): Promise<SymbolItem[]> {
    const lists = await this.ask((p) => p.documentSymbols?.(tab))
    return cleanSymbols(lists.flat(), tab.frame.lineCount)
  }

  /** Every provider's folding ranges; `null` when none has any, and the
   * text folds by indentation. The server sorts out nesting and limits. */
  async foldingRanges(tab: BufferState): Promise<FoldingRangeItem[] | null> {
    const lists = await this.ask((p) => p.foldingRanges?.(tab))
    return lists.length === 0 ? null : lists.flat().slice(0, MAX_FOLDING_RANGES)
  }

  /** The answers of the providers that have one; those of `fallback`
   * providers when no other has. A provider that fails has none. */
  private async ask<T>(question: (p: LanguageProvider) => Promise<T[] | null> | undefined): Promise<T[][]> {
    for (const fallback of [false, true]) {
      const group = this.providers.filter(p => !!p.fallback === fallback)
      const answers = await Promise.all(group.map(p => question(p)?.catch(() => null)))
      const given = answers.filter((a): a is T[] => a != null)
      if (given.length) return given
    }
    return []
  }

  /** Every provider's code actions, in provider order. */
  async codeActions(tab: BufferState, ask: CodeActionAsk): Promise<CodeActionSet> {
    const results = await Promise.all(this.providers.map((p) => p.codeActions?.(tab, ask).catch(() => null) ?? null))
    const set: CodeActionSet = { actions: [], sources: [] }
    for (const [i, result] of results.entries()) {
      if (!result) continue
      result.actions.forEach((action, index) => {
        if (set.actions.length >= MAX_CODE_ACTIONS) return
        set.actions.push(action)
        set.sources.push({ provider: this.providers[i]!, resultId: result.resultId, index })
      })
    }
    return set
  }

  /** Applies action `index` of a menu; `null` when its provider cannot. */
  async applyCodeAction(set: CodeActionSet, index: number, allowOutside = false): Promise<CodeActionApplyResult | null> {
    const source = set.sources[index]
    if (!source?.provider.applyCodeAction) return null
    return source.provider.applyCodeAction(source.resultId, source.index, allowOutside)
  }

  /** The first provider's signatures that has some, as VS Code takes the
   * best provider's. */
  async signatureHelp(tab: BufferState, ask: SignatureAsk): Promise<SignatureHelpResult | null> {
    const results = await Promise.all(this.providers.map((p) => p.signatureHelp?.(tab, ask).catch(() => null) ?? null))
    return results.find((r) => r && r.signatures.length > 0) ?? null
  }

  /** The highlights of the first provider that has an answer; the word
   * highlights when none does. */
  async documentHighlights(tab: BufferState): Promise<HighlightItem[]> {
    const lists = await this.ask((p) => p.documentHighlights?.(tab))
    return lists[0] ?? []
  }

  /** Every provider's workspace symbols. */
  async workspaceSymbols(query: string): Promise<WorkspaceSymbolSet> {
    const results = await Promise.all(this.providers.map((p) => p.workspaceSymbols?.(query).catch(() => null) ?? null))
    const set: WorkspaceSymbolSet = { symbols: [], sources: [] }
    for (const [i, result] of results.entries()) {
      if (!result) continue
      result.symbols.forEach((symbol, index) => {
        if (set.symbols.length >= MAX_WORKSPACE_SYMBOLS) return
        set.symbols.push(symbol)
        set.sources.push({ provider: this.providers[i]!, resultId: result.resultId, index })
      })
    }
    return set
  }

  async resolveWorkspaceSymbol(set: WorkspaceSymbolSet, index: number): Promise<WorkspaceSymbol | null> {
    const source = set.sources[index]
    const symbol = set.symbols[index] ?? null
    if (!source?.provider.resolveWorkspaceSymbol || !symbol?.resolve) return symbol
    return (await source.provider.resolveWorkspaceSymbol(source.resultId, source.index).catch(() => null)) ?? symbol
  }

  /** The first provider's selection ranges that has them; the buffer's own
   * when none does. */
  async selectionRanges(tab: BufferState): Promise<{ selections: CharRange[]; ranges: CharRange[][] } | null> {
    for (const fallback of [false, true]) {
      for (const p of this.providers) {
        if (!!p.fallback !== fallback) continue
        const result = await p.selectionRanges?.(tab).catch(() => null)
        if (result) return result
      }
    }
    return null
  }

  /** Formats with the first provider that can. */
  async formatRange(tab: BufferState, range: CharRange | null): Promise<BufferState | null> {
    for (const p of this.providers) {
      const state = await p.formatRange?.(tab, range).catch(() => null)
      if (state) return state
    }
    return null
  }

  async formatOnType(tab: BufferState, ch: string): Promise<BufferState | null> {
    for (const p of this.providers) {
      const state = await p.formatOnType?.(tab, ch).catch(() => null)
      if (state) return state
    }
    return null
  }

  async resolveCompletion(set: CompletionSet, index: number): Promise<CompletionResolveResult | null> {
    const source = set.sources[index]
    if (!source?.provider.resolveCompletion) return null
    return source.provider.resolveCompletion(source.resultId, source.index).catch(() => null)
  }
}
