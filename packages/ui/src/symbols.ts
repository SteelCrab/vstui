// The document symbols of the active editor, one source for the outline,
// the breadcrumbs and Go to Symbol (`@`): asked of the providers once per
// version of the text, a moment after the last edit.

import type { BufferState, SymbolItem } from "@vstui/protocol"

/** The most symbols kept of a document. */
export const MAX_SYMBOLS = 10_000
/** The deepest symbol kept; deeper ones are left out. */
export const MAX_SYMBOL_DEPTH = 64
/** The most folding ranges sent on to the server. */
export const MAX_FOLDING_RANGES = 100_000
/** A symbol name is cut to this many chars. */
const MAX_NAME = 500

/** Text from a provider for one row: control chars (escape sequences
 * among them) become spaces, and it is cut to `MAX_NAME` chars. */
export function plainName(text: string): string {
  return [...String(text).slice(0, MAX_NAME * 2)]
    .slice(0, MAX_NAME)
    .map((c) => (/[\u0000-\u001f\u007f-\u009f]/.test(c) ? " " : c))
    .join("")
}

/** Symbols from providers are data: names are drawn safely, lines are in
 * the document, the depth is a whole number up to `MAX_SYMBOL_DEPTH`, and
 * there are at most `MAX_SYMBOLS`. */
export function cleanSymbols(items: SymbolItem[], lineCount: number): SymbolItem[] {
  const last = Math.max(0, lineCount - 1)
  const line = (n: unknown) => (Number.isFinite(n) ? Math.max(0, Math.min(last, Math.floor(n as number))) : 0)
  const col = (n: unknown) => (Number.isFinite(n) ? Math.max(0, Math.floor(n as number)) : 0)
  const out: SymbolItem[] = []
  for (const s of items) {
    if (out.length >= MAX_SYMBOLS) break
    if (!s || typeof s.name !== "string") continue
    const depth = col(s.depth)
    if (depth > MAX_SYMBOL_DEPTH) continue
    const at = line(s.line)
    const start = col(s.start)
    const item: SymbolItem = {
      name: plainName(s.name),
      kind: col(s.kind),
      depth,
      line: at,
      start,
      end: Math.max(start, col(s.end)),
      startLine: Math.min(at, line(s.startLine ?? at)),
      endLine: Math.max(at, line(s.endLine ?? at)),
    }
    if (typeof s.detail === "string" && s.detail) item.detail = plainName(s.detail)
    out.push(item)
  }
  return out
}

/** A symbol with the ones nested in it. `key` names it by its place in
 * the tree, to keep it collapsed or selected across updates. */
export type SymbolNode = { item: SymbolItem; children: SymbolNode[]; parent: SymbolNode | null; key: string }

/** The tree of symbols in document order, nested by depth. */
export function symbolTree(items: SymbolItem[]): SymbolNode[] {
  const roots: SymbolNode[] = []
  const stack: SymbolNode[] = []
  // By parent (null: the roots), how many children have each name so far.
  const names = new Map<SymbolNode | null, Map<string, number>>()
  for (const item of items) {
    while (stack.length > 0 && stack[stack.length - 1]!.item.depth >= item.depth) stack.pop()
    const parent = stack[stack.length - 1] ?? null
    const siblings = parent ? parent.children : roots
    let counts = names.get(parent)
    if (!counts) names.set(parent, (counts = new Map()))
    const same = counts.get(item.name) ?? 0
    counts.set(item.name, same + 1)
    const key = `${parent ? `${parent.key}/` : ""}${item.name}#${same}`
    const node: SymbolNode = { item, children: [], parent, key }
    siblings.push(node)
    stack.push(node)
  }
  return roots
}

/** Whether a symbol's whole range holds a line. */
function holds(node: SymbolNode, line: number): boolean {
  return node.item.startLine <= line && line <= node.item.endLine
}

/** The symbols whose ranges hold `line`, outermost first: the
 * breadcrumbs' symbol path. The innermost wins where siblings overlap. */
export function symbolPath(roots: SymbolNode[], line: number): SymbolNode[] {
  const path: SymbolNode[] = []
  let level = roots
  for (;;) {
    let found: SymbolNode | undefined
    for (const node of level) if (holds(node, line) && (!found || node.item.startLine >= found.item.startLine)) found = node
    if (!found) return path
    path.push(found)
    level = found.children
  }
}

type Known = { bufferId: number; version: number; items: SymbolItem[]; roots: SymbolNode[] }

/** The document symbols of the active editor. `ask` asks the providers;
 * `changed` is told when new symbols come. */
export class DocumentSymbols {
  private known: Known | null = null
  /** The `key` the known symbols were asked with. */
  private knownKey = ""
  /** The question out now, by buffer and version. */
  private asking: { bufferId: number; version: number; key: string; answer: Promise<SymbolItem[]> } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The buffer, version and key the timer will ask for. */
  private pending = ""
  /** What else the symbols depend on, such as the running language servers. */
  private key = ""
  private disposed = false

  constructor(
    private readonly ask: (tab: BufferState) => Promise<SymbolItem[]>,
    private readonly current: () => BufferState | null,
    private readonly changed: () => void,
    private readonly delay = 300,
  ) {}

  /** The symbols of the tab's text now; asks when they are not known. */
  async get(tab: BufferState): Promise<SymbolItem[]> {
    const known = this.known
    if (known && known.bufferId === tab.bufferId && known.version === tab.version && this.fresh()) return known.items
    const asking = this.asking
    if (asking && asking.bufferId === tab.bufferId && asking.version === tab.version && asking.key === this.key) return asking.answer
    const key = this.key
    const answer = this.ask(tab).catch(() => [] as SymbolItem[])
    this.asking = { bufferId: tab.bufferId, version: tab.version, key, answer }
    const items = await answer
    if (this.asking?.answer === answer) this.asking = null
    // A later version may have come in meanwhile; it is kept. An answer
    // for a tab no longer shown is not kept either: the shown tab's stay.
    const newer = this.known && this.known.bufferId === tab.bufferId && this.known.version > tab.version
    const shown = this.current()?.bufferId === tab.bufferId
    if (!newer && shown && !this.disposed) {
      this.known = { bufferId: tab.bufferId, version: tab.version, items, roots: symbolTree(items) }
      this.knownKey = key
      this.changed()
    }
    return items
  }

  private fresh(): boolean {
    return this.knownKey === this.key
  }

  /** The last symbols known of a buffer, maybe of an older version: they
   * show until the new ones come. */
  latest(bufferId: number | null): Known | null {
    return this.known && this.known.bufferId === bufferId ? this.known : null
  }

  /** The active editor now, after any change: asks again once its text
   * or `key` (what else the symbols come from) stopped changing for
   * `delay` ms. Each change waits again, as VS Code's delayer does: no
   * question goes out while typing goes on; the views keep the last
   * symbols meanwhile. */
  follow(tab: BufferState | null, key: string): void {
    this.key = key
    if (!tab) return
    const known = this.known
    if (known && known.bufferId === tab.bufferId && known.version === tab.version && this.fresh()) return
    const asking = this.asking
    if (asking && asking.bufferId === tab.bufferId && asking.version === tab.version && asking.key === key) return
    const target = `${tab.bufferId}:${tab.version}:${key}`
    if (this.timer && this.pending === target) return
    if (this.timer) clearTimeout(this.timer)
    this.pending = target
    // A tab just shown is asked at once; an edit waits for typing to pause.
    const wait = known?.bufferId === tab.bufferId ? this.delay : 0
    this.timer = setTimeout(() => {
      this.timer = null
      const now = this.current()
      if (now && !this.disposed) void this.get(now)
    }, wait)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
