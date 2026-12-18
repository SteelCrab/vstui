import { afterEach, describe, expect, jest, test } from "bun:test"
import type { BufferState, FoldingRangeItem, SymbolItem } from "@vstui/protocol"
import { FoldingRangeSource } from "../src/folding-ranges"
import { DocumentSymbols, symbolTree } from "../src/symbols"

const sym = (name: string, depth = 0, line = 0): SymbolItem => ({ name, kind: 12, depth, line, start: 0, end: name.length, startLine: line, endLine: line })
const tab = (bufferId: number, version: number) => ({ bufferId, version }) as BufferState

/** Lets answered promises run their `then`s. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

afterEach(() => jest.useRealTimers())

describe("symbolTree", () => {
  test("is linear: 10000 symbols of one name at one level, each with its own key", () => {
    const items = Array.from({ length: 10_000 }, (_, i) => sym("same", 0, i))
    const started = performance.now()
    const roots = symbolTree(items)
    // Generous for a slow CI machine: the quadratic tree took 150 ms here.
    expect(performance.now() - started).toBeLessThan(60)
    expect(roots).toHaveLength(10_000)
    expect(new Set(roots.map((r) => r.key)).size).toBe(10_000)
    expect(roots[1]!.key).toBe("same#1")
    const nested = symbolTree([sym("a"), sym("x", 1), sym("x", 1), sym("a"), sym("x", 1)])
    expect(nested.map((n) => n.children.map((c) => c.key))).toEqual([["a#0/x#0", "a#0/x#1"], ["a#1/x#0"]])
  })
})

describe("DocumentSymbols", () => {
  test("a late answer for a tab no longer shown does not replace the shown tab's symbols", async () => {
    const answers = new Map<number, (items: SymbolItem[]) => void>()
    let current = tab(1, 1)
    const symbols = new DocumentSymbols(
      (t) => new Promise<SymbolItem[]>((resolve) => answers.set(t.bufferId, resolve)),
      () => current,
      () => {},
    )
    const first = symbols.get(tab(1, 1))
    current = tab(2, 1)
    const second = symbols.get(tab(2, 1))
    answers.get(2)!([sym("b")])
    await second
    answers.get(1)!([sym("a")])
    expect(await first).toEqual([sym("a")])
    expect(symbols.latest(2)?.items).toEqual([sym("b")])
    expect(symbols.latest(1)).toBeNull()
  })

  test("asks once typing pauses: each edit waits again (debounce)", async () => {
    jest.useFakeTimers()
    const asked: number[] = []
    let current = tab(1, 1)
    const symbols = new DocumentSymbols(
      async (t) => {
        asked.push(t.version)
        return []
      },
      () => current,
      () => {},
      300,
    )
    // A tab just shown is asked at once.
    symbols.follow(current, "k")
    jest.advanceTimersByTime(0)
    await settle()
    expect(asked).toEqual([1])
    for (const version of [2, 3, 4]) {
      current = tab(1, version)
      symbols.follow(current, "k")
      // The cursor moves too: the same text does not wait again.
      symbols.follow(current, "k")
      jest.advanceTimersByTime(100)
    }
    expect(asked).toEqual([1])
    jest.advanceTimersByTime(200)
    await settle()
    expect(asked).toEqual([1, 4])
    symbols.dispose()
  })
})

describe("FoldingRangeSource", () => {
  test("an empty answer after a provider's ranges keeps them, unless what gives ranges changed", async () => {
    const answers: (FoldingRangeItem[] | null)[] = [[{ startLine: 0, endLine: 2 }], null, null]
    const applied: (FoldingRangeItem[] | null)[] = []
    let current = tab(1, 1)
    const source = new FoldingRangeSource(
      async () => answers.shift() ?? null,
      () => current,
      async (_, ranges) => void applied.push(ranges),
      0,
    )
    const run = async (version: number, key: string) => {
      current = tab(1, version)
      source.follow(current, key, true)
      await Bun.sleep(5)
      await settle()
    }
    await run(1, "server running")
    expect(applied).toEqual([[{ startLine: 0, endLine: 2 }]])
    // A request that timed out or gave way answers null: the ranges stay, moved by the server.
    await run(2, "server running")
    expect(applied).toHaveLength(1)
    // The server stopped: indentation again.
    await run(3, "server stopped")
    expect(applied).toEqual([[{ startLine: 0, endLine: 2 }], null])
    source.dispose()
  })

  test("asks once typing pauses: each edit waits again (debounce)", async () => {
    jest.useFakeTimers()
    const asked: number[] = []
    let current = tab(1, 1)
    const source = new FoldingRangeSource(
      async (t): Promise<FoldingRangeItem[]> => {
        asked.push(t.version)
        return [{ startLine: 0, endLine: 1 }]
      },
      () => current,
      async () => {},
      250,
    )
    source.follow(current, "k", true)
    jest.advanceTimersByTime(0)
    await settle()
    expect(asked).toEqual([1])
    for (const version of [2, 3, 4]) {
      current = tab(1, version)
      source.follow(current, "k", true)
      source.follow(current, "k", true)
      jest.advanceTimersByTime(100)
    }
    expect(asked).toEqual([1])
    jest.advanceTimersByTime(150)
    await settle()
    expect(asked).toEqual([1, 4])
    source.dispose()
  })
})
