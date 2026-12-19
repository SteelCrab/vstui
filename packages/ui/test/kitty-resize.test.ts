import { BoxRenderable, ImageRenderable, type Renderable } from "@opentui/core"
import { createTestRenderer, ManualClock } from "@opentui/core/testing"
import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { Readable, Writable } from "node:stream"
import { Conversations, WorkspaceNav } from "../src/agent-workspace"
import { ChatTabs } from "../src/chat-tabs"
import { watchKittyResize } from "../src/kitty-resize"
import { iconSet } from "../src/panels"

function images(node: Renderable): ImageRenderable[] {
  return node.getChildren().filter((child): child is ImageRenderable => child instanceof ImageRenderable && !!child.source)
}

async function setup() {
  const clock = new ManualClock()
  const signals = new EventEmitter()
  const stdin = new Readable({ read() {} }) as NodeJS.ReadStream
  let bytes = ""
  const stdout = new Writable({ write(data, _encoding, done) { bytes += data.toString(); done() } }) as NodeJS.WriteStream
  const t = await createTestRenderer({
    width: 120, height: 38, clock, stdin, stdout, bufferedOutput: "stdout",
    screenMode: "alternate-screen", kittyImageTransport: "zlib",
  })
  try {
    // A protocol reply, not a JS-only override, lets the native session emit real Kitty packets.
    await t.renderer.setupTerminal()
    const probe = bytes.match(/\x1b_Gi=(\d+),[^;]+a=q/)
    if (!probe) throw new Error("No graphics probe in test terminal")
    stdin.emit("data", Buffer.from("\x1b_Gi=" + probe[1] + ";OK\x1b\\"))
    expect(t.renderer.capabilities?.kitty_graphics).toBe(true)
    watchKittyResize(t.renderer, signals)
    const body = new BoxRenderable(t.renderer, { flexGrow: 1, flexDirection: "row" })
    const nav = new WorkspaceNav(t.renderer, iconSet(undefined), () => {})
    const tabs = new ChatTabs(t.renderer, () => {}, true)
    nav.visible = true
    tabs.height = 3
    tabs.flexGrow = 1
    const chats = new Conversations()
    chats.start("codex", undefined, true)
    tabs.sync(chats.chats, chats.active)
    body.add(nav)
    body.add(tabs)
    t.renderer.root.add(body)
    const layout = () => nav.layoutFor(t.renderer.width, t.renderer.height)
    layout()
    t.renderer.on("resize", layout)
    const render = async () => {
      await t.renderOnce()
      await t.renderOnce()
      const packets = Array.from(bytes.matchAll(/\x1b_G([^;\x1b]+)/g), m => m[1]!)
      const positions = Array.from(bytes.matchAll(/\x1b\[(\d+);(\d+)H\x1b_Ga=p,[^\x1b]*?c=(\d+),r=(\d+)/g),
        match => match.slice(1).join(","))
      bytes = ""
      return { packets, positions }
    }
    await render()
    expect(images(nav).length).toBeGreaterThan(3)
    expect(images(tabs)).toHaveLength(2)
    return { t, tabs, nav, clock, signals, render }
  } catch (error) {
    await t.dispose()
    throw error
  }
}

test("a resize burst restores each sidebar and tab image exactly once after the layout settles", async () => {
  const { t, nav, tabs, signals, clock, render } = await setup()
  try {
    for (const cols of [151, 114, 138]) {
      signals.emit("SIGWINCH")
      t.resize(cols, 38)
      await render()
      clock.advance(30)
    }
    const views = [...images(nav), ...images(tabs)]
    const originals = views.map(v => v.source)
    clock.advance(45)
    await Promise.resolve()
    const { packets, positions } = await render()
    expect(positions.sort()).toEqual(views.map(v => [v.y + 1, v.x + 1, v.width, v.height].join(",")).sort())
    const placements = packets.filter(p => p.startsWith("a=p,"))
    expect(placements).toHaveLength(views.length)
    expect(new Set(placements.map(p => p.match(/,p=(\d+)/)?.[1])).size).toBe(views.length)
    for (const placement of placements) {
      const id = placement.match(/,i=(\d+),/)?.[1]
      const deleted = packets.findIndex(p => p.startsWith("a=d,d=I,i=" + id + ","))
      const upload = packets.findIndex(p => p.startsWith("a=t,") && p.includes(",i=" + id + ","))
      expect(deleted).toBeGreaterThanOrEqual(0)
      expect(upload).toBeGreaterThan(deleted)
      expect(packets.indexOf(placement)).toBeGreaterThan(upload)
    }
    views.forEach((v, i) => expect(v.source).toBe(originals[i]))
    clock.advance(240)
    expect((await render()).packets).toEqual([])
  } finally {
    await t.dispose()
  }
  expect(signals.listenerCount("SIGWINCH")).toBe(0)
})

test("font changes with the same grid refresh only the visible Kitty surfaces", async () => {
  const { t, nav, tabs, signals, clock, render } = await setup()
  try {
    nav.visible = false
    await render()
    const sidebar = images(nav).map(v => v.image)
    signals.emit("SIGWINCH")
    clock.advance(190)
    await Promise.resolve()
    const { packets } = await render()
    expect(packets.filter(p => p.startsWith("a=p,"))).toHaveLength(images(tabs).length)
    images(nav).forEach((v, i) => expect(v.image).toBe(sidebar[i]!))
    signals.emit("SIGWINCH")
  } finally {
    await t.dispose()
  }
  clock.advance(200)
  expect(signals.listenerCount("SIGWINCH")).toBe(0)
})
