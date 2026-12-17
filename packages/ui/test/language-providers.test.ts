import { expect, test } from "bun:test"
import type { BufferState, CompletionEntry } from "@vstui/protocol"
import { LanguageProviders, serverProvider, type LanguageProvider } from "../src/language-providers"
import type { RpcClient } from "../src/rpc"

const tab = { bufferId: 3 } as BufferState
const entry = (label: string): CompletionEntry => ({ label, kind: 1, filterText: label, sortText: label, insertText: label, preselect: false })

test("hovers and locations of every provider are merged", async () => {
  const p = new LanguageProviders()
  p.add({ hover: async () => ({ text: "from a", markdown: true }), locations: async () => [{ path: "/a", line: 1, start: 0, end: 1, preview: "" }] })
  p.add({ hover: async () => ({ text: " ", markdown: false }) })
  p.add({ hover: async () => ({ text: "from c", markdown: false }), locations: async () => { throw new Error("down") } })
  expect(await p.hover(tab, null)).toEqual({ text: "from a\n\n---\n\nfrom c", markdown: true })
  expect((await p.locations(tab, "definition")).map((l) => l.path)).toEqual(["/a"])
})

test("a merged completion list applies an item through the provider that gave it", async () => {
  const applied: unknown[] = []
  const provider = (name: string, resultId: number): LanguageProvider => ({
    completion: async () => ({ resultId, items: [entry(`${name}1`), entry(`${name}2`)], isIncomplete: name === "b", prefix: "x" }),
    applyCompletion: async (bufferId, r, index) => {
      applied.push([name, bufferId, r, index])
      return tab
    },
  })
  const p = new LanguageProviders()
  p.add(provider("a", 10))
  p.add(provider("b", 20))
  const set = await p.completion(tab, null)
  expect(set.result.items.map((i) => i.label)).toEqual(["a1", "a2", "b1", "b2"])
  expect([set.result.isIncomplete, set.result.prefix]).toEqual([true, "x"])
  await p.applyCompletion(set, 3, 3)
  expect(applied).toEqual([["b", 3, 20, 1]])
})

test("providers are asked for completions at once; the list keeps their order", async () => {
  const started: string[] = []
  const slow = (name: string, ms: number): LanguageProvider => ({
    completion: async () => {
      started.push(name)
      await Bun.sleep(ms)
      return { resultId: 1, items: [entry(name)], isIncomplete: false, prefix: "" }
    },
  })
  const p = new LanguageProviders()
  p.add(slow("a", 1000))
  p.add(slow("b", 1000))
  const asked = Date.now()
  const set = await p.completion(tab, null)
  // Together: 1 s; one after the other: 2 s.
  expect(Date.now() - asked).toBeLessThan(1800)
  expect(started).toEqual(["a", "b"])
  expect(set.result.items.map((i) => i.label)).toEqual(["a", "b"])
})

test("applying a completion passes the clipboard on, for $CLIPBOARD in snippets", async () => {
  const calls: unknown[] = []
  const rpc = { call: async (method: string, params: unknown) => (calls.push([method, params]), tab) } as unknown as RpcClient
  const p = new LanguageProviders()
  const set = { result: { resultId: 1, items: [entry("a")], isIncomplete: false, prefix: "" }, sources: [{ provider: serverProvider(rpc), resultId: 7, index: 0 }] }
  await p.applyCompletion(set, 3, 0, "copied")
  expect(calls).toEqual([["language/completionApply", { bufferId: 3, resultId: 7, index: 0, clipboard: "copied" }]])
})
