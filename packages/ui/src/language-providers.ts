// Where language features come from. The vstui server's language servers
// are one provider; another source (such as an extension host) can add
// itself as a provider, and its answers merge with the others'.

import type {
  BufferState,
  CellPosition,
  CompletionEntry,
  CompletionResolveResult,
  CompletionResult,
  FoldingRangeItem,
  HoverResult,
  LocationItem,
  LocationKind,
  SymbolItem,
} from "@vstui/protocol"
import type { RpcClient } from "./rpc"
import { cleanSymbols, MAX_FOLDING_RANGES } from "./symbols"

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
  /** Gives symbols and folding ranges only when no other provider has
   * any, as Markdown's own, which a Markdown language server's replace. */
  fallback?: boolean
}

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
  }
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
    const answers = await Promise.all(this.providers.map(async (p) => ({ p, answer: await (question(p) ?? null)?.catch(() => null) })))
    const given = answers.filter((a): a is { p: LanguageProvider; answer: T[] } => a.answer !== null && a.answer !== undefined)
    const main = given.filter((a) => !a.p.fallback)
    return (main.length > 0 ? main : given).map((a) => a.answer)
  }

  async resolveCompletion(set: CompletionSet, index: number): Promise<CompletionResolveResult | null> {
    const source = set.sources[index]
    if (!source?.provider.resolveCompletion) return null
    return source.provider.resolveCompletion(source.resultId, source.index).catch(() => null)
  }
}
