import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { ExtensionStore, extensionsDir } from "../src/extensions/store"
import { sampleExtension, vsix, zip } from "./zip-writer"

const fresh = () => new ExtensionStore(mkdtempSync(join(tmpdir(), "vstui-store-")))

describe("extension store", () => {
  test("the folder comes from VSTUI_EXTENSIONS_DIR, else ~/.vstui/extensions", () => {
    expect(extensionsDir({ VSTUI_EXTENSIONS_DIR: "/x/ext" })).toBe("/x/ext")
    expect(extensionsDir({})).toBe(join(homedir(), ".vstui", "extensions"))
  })

  test("installs a VSIX into publisher.name-version and lists it enabled", () => {
    const store = fresh()
    const installed = store.installVsix(vsix(sampleExtension({ name: "Hello", publisher: "Test" })), "vsix")
    expect(installed.manifest.id).toBe("Test.Hello")
    expect(installed.manifest.path).toBe(join(store.root, "test.hello-1.0.0"))
    expect(existsSync(join(store.root, "test.hello-1.0.0", "extension.js"))).toBe(true)
    const [only, ...rest] = store.list()
    expect(rest).toEqual([])
    expect(only!.enabled).toBe(true)
    expect(only!.source).toBe("vsix")
    const meta = JSON.parse(readFileSync(join(store.root, "extensions.json"), "utf8"))
    expect(meta).toEqual([
      { identifier: { id: "test.hello" }, version: "1.0.0", relativeLocation: "test.hello-1.0.0", metadata: { installedTimestamp: expect.any(Number), source: "vsix" } },
    ])
  })

  test("disable and enable persist; uninstall removes the folder", () => {
    const store = fresh()
    store.installVsix(vsix(sampleExtension({})), "gallery")
    store.setEnabled("TEST.hello", false)
    expect(new ExtensionStore(store.root).list()[0]!.enabled).toBe(false)
    store.setEnabled("test.hello", true)
    expect(store.list()[0]!.enabled).toBe(true)
    store.uninstall("test.hello")
    expect(store.list()).toEqual([])
    expect(existsSync(join(store.root, "test.hello-1.0.0"))).toBe(false)
    expect(() => store.uninstall("test.hello")).toThrow("Extension 'test.hello' is not installed.")
  })

  test("a new version replaces the old one and keeps the enabled state", () => {
    const store = fresh()
    store.installVsix(vsix(sampleExtension({ version: "1.0.0" })), "vsix")
    store.setEnabled("test.hello", false)
    store.installVsix(vsix(sampleExtension({ version: "1.1.0" })), "vsix")
    const list = store.list()
    expect(list.map((e) => [e.manifest.version, e.enabled])).toEqual([["1.1.0", false]])
    expect(existsSync(join(store.root, "test.hello-1.0.0"))).toBe(false)
  })

  test("a broken VSIX leaves nothing behind", () => {
    const store = fresh()
    expect(() => store.installVsix(zip([{ name: "extension/readme.md", data: "x" }]), "vsix")).toThrow("The VSIX has no extension/package.json.")
    expect(() => store.installVsix(new TextEncoder().encode("junk"), "vsix")).toThrow("not a zip archive")
    expect(() => store.installVsix(zip([{ name: "extension/../../evil.js", data: "x" }]), "vsix")).toThrow("unsafe path")
    expect(readdirSync(store.root)).toEqual([])
  })

  test("folders copied in by hand count; broken ones are reported", () => {
    const store = fresh()
    const dir = join(store.root, "me.manual-0.1.0")
    mkdirSync(dir)
    const files = sampleExtension({ name: "manual", publisher: "me", version: "0.1.0" })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    mkdirSync(join(store.root, "broken"))
    writeFileSync(join(store.root, "broken", "package.json"), "{ nope")
    expect(store.list().map((e) => [e.manifest.id, e.enabled, e.source])).toEqual([["me.manual", true, "folder"]])
    expect(store.problems).toEqual([expect.stringContaining("broken: ")])
  })
})
