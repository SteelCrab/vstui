import { afterEach, describe, expect, test } from "bun:test"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import type { KeyInput } from "../src/keymap"
import { machineStatus, RemoteModel, RemoteView, type RemoteRow } from "../src/remote-view"

function key(name: string): KeyInput {
  return { name, sequence: "", ctrl: false, shift: false, meta: false, option: false }
}

/** The rows as short strings. */
function labels(rows: RemoteRow[]): string[] {
  return rows.map((r) => {
    switch (r.kind) {
      case "header":
        return `# ${r.text}`
      case "host":
        return `host ${r.host}`
      case "recent":
        return `recent ${r.folder.host} ${r.folder.path}`
      case "note":
        return `note ${r.text}`
      default:
        return r.kind
    }
  })
}

function model(): RemoteModel {
  const m = new RemoteModel()
  m.setHosts(["alpha", "beta"], "/home/me/.ssh/config")
  m.setRecent([{ host: "alpha", path: "/srv/app" }])
  return m
}

describe("RemoteModel", () => {
  test("a local window lists Connect to Host, the SSH hosts and recent folders", () => {
    expect(labels(model().rows())).toEqual([
      "# SSH",
      "connect",
      "host alpha",
      "host beta",
      "# RECENT",
      "recent alpha /srv/app",
    ])
  })

  test("no hosts says which config file was read", () => {
    const m = new RemoteModel()
    m.setHosts([], "/home/me/.ssh/config")
    expect(labels(m.rows())).toEqual(["# SSH", "connect", "note No hosts in /home/me/.ssh/config"])
  })

  test("a remote window shows the host and Close Remote Connection first", () => {
    const m = model()
    m.current = { host: "alpha", path: "/srv/app" }
    expect(labels(m.rows()).slice(0, 4)).toEqual(["# SSH: alpha", "note /srv/app", "closeRemote", "# SSH"])
    m.disconnected = true
    expect(labels(m.rows()).slice(0, 5)).toEqual(["# SSH: alpha (disconnected)", "note /srv/app", "reconnect", "closeRemote", "# SSH"])
  })

  test("while the connection is being restored, the host says so and offers to try now", () => {
    const m = model()
    m.current = { host: "alpha", path: "/srv/app" }
    m.reconnecting = true
    expect(m.offline).toBe(true)
    expect(labels(m.rows()).slice(0, 4)).toEqual(["# SSH: alpha (reconnecting)", "note /srv/app", "reconnect", "closeRemote"])
    expect(m.machines()[0]).toEqual({ host: "alpha", state: "reconnecting" })
    expect(machineStatus(m.machines()[0]!)).toBe("Reconnecting…")
  })

  test("arrows skip headers and notes; Enter says what to do", () => {
    const m = model()
    expect(m.activate()).toEqual({ kind: "connect" })
    m.key(key("down"))
    expect(m.key(key("return"))).toEqual({ kind: "host", host: "alpha" })
    m.key(key("down"))
    m.key(key("down"))
    expect(m.key(key("return"))).toEqual({ kind: "open", folder: { host: "alpha", path: "/srv/app" } })
    m.key(key("down"))
    expect(m.activate()).toEqual({ kind: "open", folder: { host: "alpha", path: "/srv/app" } })
    m.key(key("up"))
    m.key(key("up"))
    m.key(key("up"))
    m.key(key("up"))
    expect(m.activate()).toEqual({ kind: "connect" })
    expect(m.key(key("escape"))).toEqual({ kind: "close" })
  })

  test("in a remote window the first entry is Close Remote Connection", () => {
    const m = model()
    m.current = { host: "alpha", path: "/srv/app" }
    expect(m.activate()).toEqual({ kind: "closeRemote" })
    m.disconnected = true
    m.reset()
    expect(m.activate()).toEqual({ kind: "reconnect" })
  })

  test("a click on a row selects it; on a header it does nothing", () => {
    const m = model()
    expect(m.click(0)).toBeNull()
    expect(m.click(3)).toEqual({ kind: "host", host: "beta" })
  })
})

describe("RemoteView", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    await t?.dispose()
    t = null
  })

  test("draws the title, the sections and the selection", async () => {
    t = await createTestRenderer({ width: 40, height: 12 })
    const m = model()
    const view = new RemoteView(t.renderer, m, { row: () => {} }, "⇄")
    view.visible = true
    t.renderer.root.add(view)
    await t.renderOnce()
    const frame = t.captureCharFrame()
    expect(frame).toContain("REMOTE")
    expect(frame).toContain("▾ SSH")
    expect(frame).toContain("Connect to Host...")
    expect(frame).toContain("⇄ alpha")
    expect(frame).toContain("▾ RECENT")
    expect(frame).toContain("/srv/app")
  })
})
