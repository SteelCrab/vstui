import { expect, test } from "bun:test"
import { createCanvas } from "@napi-rs/canvas"
import { ImageRenderable, type NativeImage } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { ChatWorkspace, Conversations, type WorkspaceAction } from "../src/agent-workspace"
import { MAX_IMAGE } from "../src/chat-artwork"
import { ChatRemoteImages } from "../src/chat-remote-images"
import { iconSet } from "../src/panels"
import type { RpcClient } from "../src/rpc"

const url = "https://upload.wikimedia.org/wikipedia/commons/a/af/Tux.png"
const png = Buffer.from(createCanvas(265, 314).toBuffer("image/png"))
const ok = () => new Response(png, { headers: { "Content-Type": "image/png" } })
const resolve = async () => ["103.102.166.240"]

test("the request pins a checked IP, retains TLS verification and omits ambient credentials", async () => {
  let trusted = false
  const calls: { url: URL; options: BunFetchRequestInit }[] = []
  const images = new ChatRemoteImages(() => trusted, {
    resolve, request: async (url, options) => {
      calls.push({ url, options })
      return ok()
    },
  })
  expect(await images.read(url)).toBeUndefined()
  expect(calls).toHaveLength(0)
  trusted = true
  const [a, b] = await Promise.all([images.read(url), images.read(url + "#figure")])
  expect(a?.extension).toBe(".png")
  expect(a?.bytes).toEqual(png)
  expect(b).toBe(a)
  expect(await images.read(url)).toBe(a)
  expect(calls).toHaveLength(1)
  expect(calls[0]!.url.href).toBe("https://103.102.166.240/wikipedia/commons/a/af/Tux.png")
  const options = calls[0]!.options
  expect(options).toMatchObject({
    tls: { serverName: "upload.wikimedia.org", rejectUnauthorized: true },
    proxy: false, credentials: "omit", redirect: "manual", decompress: false, keepalive: false,
  })
  const headers = new Headers(options.headers)
  expect(headers.get("Host")).toBe("upload.wikimedia.org")
  for (const key of ["Cookie", "Authorization", "Referer", "Proxy-Authorization"]) expect(headers.has(key)).toBe(false)
  trusted = false
  expect(await images.read(url)).toBeUndefined()
})

test("no network request for credentials, special addresses or mixed public and private answers", async () => {
  let queries = 0
  let requests = 0
  const request = async () => { requests++; return ok() }
  const loader = new ChatRemoteImages(() => true, { resolve: async () => { queries++; return resolve() }, request })
  for (const target of [
    "http://example.com/a", "file:///tmp/secret", "https://user:pass@example.org/", "https://example.org:1234/",
    "https://localhost/", "https://host.local/", "https://vault/", "https://157.0.0.1/", "https://2130706433/",
    "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://example.org\\@host/a",
  ]) expect(await loader.read(target)).toBeUndefined()
  expect(queries).toBe(0)
  for (const address of ["::1", "127.0.0.1", "10.1.2.3", "169.254.169.254", "172.17.2.1", "192.168.0.4", "100.64.0.1",
    "192.0.2.1", "168.63.129.16", "198.18.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255"]) {
    const images = new ChatRemoteImages(() => true, { request, resolve: async () => ["8.8.8.8", address] })
    expect(await images.read(url)).toBeUndefined()
  }
  expect(requests).toBe(0)
})

test("redirects stay unfollowed and neither the advertised length nor a streamed body can exceed the budget", async () => {
  const headers = { "Content-Type": "image/png" }
  let count = 0
  for (const response of [
    Response.redirect("https://127.0.0.1/private"),
    new Response("not an image", { headers: { "Content-Type": "text/html" } }),
    new Response(png, { headers: { ...headers, "Content-Encoding": "gzip" } }),
    new Response(png, { headers: { ...headers, "Content-Length": String(MAX_IMAGE + 1) } }),
    new Response(png, { headers: { ...headers, "Content-Length": String(png.length + 1) } }),
    new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(MAX_IMAGE))
      controller.enqueue(new Uint8Array(1))
      controller.close()
    } }), { headers }),
  ]) {
    const images = new ChatRemoteImages(() => true, { resolve, request: async () => { count++; return response } })
    expect(await images.read(url)).toBeUndefined()
    expect(await images.read(url)).toBeUndefined()
  }
  expect(count).toBe(6)
})

test("the deadline includes DNS, and the per-project cache evicts large or old responses", async () => {
  const slow = new ChatRemoteImages(() => true, { resolve: () => new Promise(() => {}), request: async () => ok() }, 20)
  expect(await slow.read(url)).toBeUndefined()
  for (const [length, count] of [[1, 17], [MAX_IMAGE, 3]] as const) {
    let calls = 0
    const images = new ChatRemoteImages(() => true, { resolve, request: async () => {
      calls++
      return new Response(new Uint8Array(length), { headers: { "Content-Type": "image/png" } })
    } })
    for (let i = 0; i < count; i++) expect((await images.read(url + i))?.bytes.length).toBe(length)
    await images.read(url + 0)
    expect(calls).toBe(count + 1)
  }
})

test("a trusted chat previews a public Markdown image and opens the original bytes on click", async () => {
  const t = await createTestRenderer({ width: 115, height: 36 })
  try {
    let trusted = false
    let requests = 0
    const remoteImages = new ChatRemoteImages(() => trusted, { resolve, request: async () => { requests++; return ok() } })
    const chats = new Conversations()
    const actions: WorkspaceAction[] = []
    const rpc = { call() { throw new Error("Remote pictures must not read workspace files") } } as unknown as RpcClient
    const view = new ChatWorkspace(t.renderer, chats, iconSet(undefined), action => actions.push(action), { rpc, root: "/test", remoteImages })
    view.visible = view.hasFocus = true
    t.renderer.root.add(view)
    chats.active.entries.push({ kind: "agent", text: "![리눅스 마스코트 턱스](" + url + ")" })
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    const thumbnail = () => view.getChildren().find(child => child instanceof ImageRenderable && (child.source as NativeImage)?.width === 265)
    await t.renderOnce()
    await t.renderOnce()
    expect(requests).toBe(0)
    trusted = true
    for (let i = 0; i < 8 && !thumbnail(); i++) await t.renderOnce()
    await t.renderOnce()
    const icon = thumbnail()
    expect(icon).toBeDefined()
    await t.mockMouse.click(icon!.x + 1, icon!.y + 1)
    expect(actions).toEqual([{ openPicture: { bytes: png, extension: ".png" } }])
    await t.mockMouse.moveTo(icon!.x + 1, icon!.y + 2)
    await t.renderOnce()
    const right = icon!.x + icon!.width + 1
    await t.mockMouse.moveTo(right, icon!.y)
    await t.renderOnce()
    await t.mockMouse.click(right, icon!.y)
    expect(actions[1]).toEqual({ copyImage: { bytes: png, extension: ".png" } })
    expect(requests).toBe(1)
    trusted = false
    await t.renderOnce()
    expect(thumbnail()).toBeUndefined()
  } finally {
    await t.dispose()
  }
})

test("a wide screenshot leaves room for its copy button even in a narrow chat pane", async () => {
  const t = await createTestRenderer({ width: 17, height: 22 })
  try {
    const sessions = new Conversations()
    const actions: WorkspaceAction[] = []
    const rpc = { call() { throw new Error("Unexpected file access") } } as unknown as RpcClient
    const view = new ChatWorkspace(t.renderer, sessions, iconSet(undefined), action => actions.push(action), { rpc, root: "/test" })
    view.appearance = { ...view.appearance, messagePadding: 0, showMascot: false }
    view.visible = view.hasFocus = true
    t.renderer.root.add(view)
    const source = { bytes: createCanvas(450, 40).encodeSync("png"), extension: ".png" }
    sessions.active.entries.push({ kind: "image", source })
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    for (let i = 0; i < 5; i++) await t.renderOnce()
    const image = view.getChildren().find(child => child instanceof ImageRenderable && (child.source as NativeImage)?.width === 450)
    if (!image) throw new Error("Screenshot not shown")
    const x = image.x + image.width
    expect(x + 3).toBeLessThanOrEqual(view.width)
    await t.mockMouse.moveTo(image.x, image.y)
    await t.renderOnce()
    await t.mockMouse.moveTo(x + 1, image.y)
    await t.renderOnce()
    await t.mockMouse.click(x + 1, image.y)
    expect(actions).toEqual([{ copyImage: source }])
  } finally {
    await t.dispose()
  }
})
