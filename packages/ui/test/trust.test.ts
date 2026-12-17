import { describe, expect, test } from "bun:test"
import type { TrustState } from "@vstui/protocol"
import type { PickerItem } from "../src/picker"
import type { RpcClient } from "../src/rpc"
import { trustQuestion, WorkspaceTrust, type TrustHost } from "../src/trust"

/** A server that answers trust calls and records them. */
function fakeRpc(state: TrustState | Error) {
  const handlers = new Map<string, (params: unknown) => void>()
  const calls: { method: string; params: unknown }[] = []
  const rpc = {
    on: (method: string, handler: (params: unknown) => void) => void handlers.set(method, handler),
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (state instanceof Error) throw state
      return state
    },
  }
  return { rpc: rpc as unknown as RpcClient, calls, notify: (method: string, params: unknown) => handlers.get(method)?.(params) }
}

function fakeHost(busy = false) {
  const picks: { placeholder: string; items: string[]; accept: (index: number) => Promise<void> }[] = []
  const flashes: string[] = []
  const host: TrustHost & { open: boolean } = {
    open: busy,
    run: (task) => void task(),
    pick: (placeholder: string, items: PickerItem[], accept: (index: number) => Promise<void>) =>
      void picks.push({ placeholder, items: items.map((i) => i.label), accept }),
    flash: (text) => void flashes.push(text),
    trustChanged: () => {},
    busy: () => host.open,
  }
  return { host, picks, flashes }
}

const state = (more: Partial<TrustState> = {}): TrustState => ({ enabled: true, trusted: false, folder: "/w/project", trustedBy: null, ...more })

describe("WorkspaceTrust", () => {
  test("an unknown trust is not trusted", async () => {
    const failing = new WorkspaceTrust(fakeRpc(new Error("no server")).rpc, fakeHost().host)
    expect(failing.trusted).toBe(false)
    await failing.load().catch(() => {})
    expect(failing.trusted).toBe(false)
    const working = new WorkspaceTrust(fakeRpc(state({ trusted: true, trustedBy: "/w/project" })).rpc, fakeHost().host)
    expect(working.trusted).toBe(false)
    await working.load()
    expect(working.trusted).toBe(true)
  })

  test("trust from a parent folder is named, and only that parent's trust is offered to stop", async () => {
    const server = fakeRpc(state({ trusted: true, trustedBy: "/w" }))
    const { host, picks } = fakeHost()
    const trust = new WorkspaceTrust(server.rpc, host)
    await trust.load()
    trust.manage()
    expect(picks[0]!.placeholder).toBe("This folder is trusted because /w is trusted.")
    expect(picks[0]!.items).toEqual(["Keep trusting /w", "Stop trusting /w (Restricted Mode)"])
    await picks[0]!.accept(1)
    expect(server.calls.at(-1)).toEqual({ method: "workspace/setTrust", params: { trusted: false, folder: "/w" } })
  })

  test("the folder's own trust is stopped without naming a folder", async () => {
    const server = fakeRpc(state({ trusted: true, trustedBy: "/w/project" }))
    const { host, picks } = fakeHost()
    const trust = new WorkspaceTrust(server.rpc, host)
    await trust.load()
    trust.manage()
    expect(picks[0]!.items).toEqual(["Keep trusting this folder", "Stop trusting this folder (Restricted Mode)"])
    await picks[0]!.accept(1)
    expect(server.calls.at(-1)).toEqual({ method: "workspace/setTrust", params: { trusted: false } })
  })

  test("the question does not take the place of an open picker", () => {
    const server = fakeRpc(state())
    const { host, picks, flashes } = fakeHost(true)
    new WorkspaceTrust(server.rpc, host)
    server.notify("workspace/trustRequired", state())
    expect(picks).toEqual([])
    expect(flashes).toEqual(["Restricted Mode: click Restricted Mode in the status bar to trust this folder."])
    // With nothing open, the question comes.
    const free = fakeHost(false)
    const other = fakeRpc(state())
    new WorkspaceTrust(other.rpc, free.host)
    other.notify("workspace/trustRequired", state())
    expect(free.picks.map((p) => p.placeholder)).toEqual([trustQuestion()])
  })
})
