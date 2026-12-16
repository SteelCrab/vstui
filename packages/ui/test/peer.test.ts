import { describe, expect, test } from "bun:test"
import { Peer, PeerError } from "../src/extensions/peer"

type Calls = { add: { params: { a: number; b: number }; result: number }; fail: { params: {}; result: never }; slow: { params: {}; result: string } }
type Notes = { hello: { name: string } }

/** Two peers whose output feeds the other, one char at a time to test split lines. */
function pair() {
  let left: Peer<Calls, Calls, Notes, Notes>
  let right: Peer<Calls, Calls, Notes, Notes>
  left = new Peer((line) => queueMicrotask(() => [...line].forEach((ch) => right.receive(ch))))
  right = new Peer((line) => queueMicrotask(() => right && left.receive(line)))
  return { left, right }
}

describe("JSON-RPC peer", () => {
  test("calls go both ways and errors come back", async () => {
    const { left, right } = pair()
    right.handle("add", ({ a, b }) => a + b)
    right.handle("fail", () => {
      throw new Error("no luck")
    })
    left.handle("add", async ({ a, b }) => a * b)
    expect(await left.call("add", { a: 2, b: 3 })).toBe(5)
    expect(await right.call("add", { a: 2, b: 3 })).toBe(6)
    await expect(left.call("fail", {})).rejects.toThrow("no luck")
    const error = await left.call("slow", {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PeerError)
    expect((error as PeerError).code).toBe(-32601)
  })

  test("notifications reach their handler", async () => {
    const { left, right } = pair()
    const heard: string[] = []
    right.on("hello", (p) => heard.push(p.name))
    left.notify("hello", { name: "x" })
    await Bun.sleep(5)
    expect(heard).toEqual(["x"])
  })

  test("a call times out, and failAll rejects what is pending", async () => {
    const { left, right } = pair()
    right.handle("slow", () => new Promise<string>(() => {}))
    await expect(left.call("slow", {}, 20)).rejects.toThrow("slow timed out")
    const pending = left.call("slow", {})
    left.failAll(new Error("host exited"))
    await expect(pending).rejects.toThrow("host exited")
  })
})
