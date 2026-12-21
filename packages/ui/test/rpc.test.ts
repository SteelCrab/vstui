import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { readFileSync, writeFileSync } from "node:fs"
import { RpcClient, RpcFailure, spawnRpc, spawnServer } from "../src/rpc"
import { tempDir } from "./temp"

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")

describe("RpcClient", () => {
  test("sends one JSON-RPC line per call", () => {
    const sent: string[] = []
    const client = new RpcClient((line) => sent.push(line))
    void client.call("fs/list", { path: "/x" })
    expect(sent).toEqual(['{"jsonrpc":"2.0","id":1,"method":"fs/list","params":{"path":"/x"}}\n'])
  })

  test("resolves the call whose id matches, across split chunks", async () => {
    const client = new RpcClient(() => {})
    const first = client.call("fs/list", { path: "/a" })
    const second = client.call("fs/list", { path: "/b" })
    client.receive('{"jsonrpc":"2.0","id":2,"result":{"entries":[]}}\n{"jsonrpc":"2.0",')
    client.receive('"id":1,"result":{"entries":[{"name":"a","path":"/a/a","isDir":false}]}}\n')
    expect((await first).entries.map((e) => e.name)).toEqual(["a"])
    expect((await second).entries).toEqual([])
  })

  test("notifications go to their handler", () => {
    const client = new RpcClient(() => {})
    const got: string[][] = []
    client.on("fs/changed", (p) => got.push(p.paths))
    client.receive('{"jsonrpc":"2.0","method":"fs/changed","params":{"paths":["/a"],"buffers":[],"conflicts":[]}}\n')
    expect(got).toEqual([["/a"]])
  })

  test("error reply rejects with code and message", async () => {
    const client = new RpcClient(() => {})
    const call = client.call("buffer/save", { bufferId: 9 })
    client.receive('{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"no open buffer with id 9"}}\n')
    const err = await call.catch((e) => e)
    expect(err).toBeInstanceOf(RpcFailure)
    expect(err.code).toBe(-32000)
    expect(err.message).toBe("no open buffer with id 9")
  })

  test("failAll rejects every pending call", async () => {
    const client = new RpcClient(() => {})
    const call = client.call("shutdown", {})
    client.failAll(new Error("server exited"))
    expect(await call.catch((e) => e.message)).toBe("server exited")
  })

  test("while suspended, pending and later calls fail; after resume, calls go out again", async () => {
    const sent: string[] = []
    const client = new RpcClient((line) => sent.push(line))
    let closed = false
    client.onClose(() => (closed = true))
    const pending = client.call("settings/get", {})
    client.receive('{"jsonrpc":"2.0",')
    client.suspend(new Error("Reconnecting to box…"))
    expect(await pending.catch((e) => e.message)).toBe("Reconnecting to box…")
    expect(await client.call("settings/get", {}).catch((e) => e.message)).toBe("Reconnecting to box…")
    expect(sent).toHaveLength(1)
    expect(closed).toBe(false)
    client.resume()
    // The half line from before the drop is gone; the next one is whole.
    // A call refused while suspended took no id.
    const next = client.call("fs/list", { path: "/x" })
    client.receive('{"jsonrpc":"2.0","id":2,"result":{"entries":[]}}\n')
    expect((await next).entries).toEqual([])
    expect(sent).toHaveLength(2)
  })

  test("after close, pending and later calls fail at once", async () => {
    const sent: string[] = []
    const client = new RpcClient((line) => sent.push(line))
    const pending = client.call("shutdown", {})
    client.close(new Error("gone"))
    expect(await pending.catch((e) => e.message)).toBe("gone")
    expect(await client.call("settings/get", {}).catch((e) => e.message)).toBe("gone")
    expect(sent).toHaveLength(1)
  })
})

describe("spawnRpc", () => {
  test("runs any command, reports its exit, and closes the client", async () => {
    const dir = tempDir("vstui-rpc-")
    const log = join(dir, "log")
    // Answers one request, then exits with 3; its stdin is a pipe, not the terminal.
    const script = `read line; [ -t 0 ] && echo tty >&2; echo '{"jsonrpc":"2.0","id":1,"result":{"path":"x"}}'; echo bye >&2; exit 3`
    const server = spawnRpc(["sh", "-c", script], { cwd: dir, logPath: log })
    expect(await server.client.call("settings/file", { scope: "user" })).toEqual({ path: "x" })
    expect(await server.exited).toBe(3)
    expect(await server.client.call("settings/get", {}).catch((e) => e.message)).toContain("exited with code 3")
    expect(readFileSync(log, "utf8")).toBe("bye\n")
    await server.stop()
  })
})

describe("spawnServer", () => {
  test("talks to the real server binary", async () => {
    const root = tempDir("vstui-rpc-")
    writeFileSync(join(root, "a.txt"), "hello")
    const config = tempDir("vstui-config-")
    const server = spawnServer(SERVER, root, join(root, "server.log"), { VSTUI_CONFIG_DIR: config })
    try {
      const init = await server.client.call("initialize", {})
      expect(init.serverVersion).toBeString()
      const state = await server.client.call("buffer/open", { path: "a.txt", width: 20, height: 5 })
      expect(state.frame.lines[0]!.text).toBe("hello")
    } finally {
      await server.stop()
    }
  })
})
