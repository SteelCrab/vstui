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

  test("a VSIX whose name, publisher or version would leave the folder is refused and touches nothing", () => {
    const parent = mkdtempSync(join(tmpdir(), "vstui-store-parent-"))
    const store = new ExtensionStore(join(parent, "extensions"))
    store.installVsix(vsix(sampleExtension({ name: "good" })), "vsix")
    const victim = join(parent, "victim")
    mkdirSync(victim)
    writeFileSync(join(victim, "keep.txt"), "keep")
    const before = readFileSync(join(store.root, "extensions.json"), "utf8")
    const bad: Record<string, string>[] = [
      { publisher: "p", name: "n", version: "1/../../victim" },
      { publisher: "p", name: "n", version: "1.0.0/.." },
      { publisher: "p", name: "../victim", version: "1.0.0" },
      { publisher: "..", name: "n", version: "1.0.0" },
      { publisher: "p/q", name: "n", version: "1.0.0" },
      { publisher: "p", name: "n", version: "1.0.0-a\\b" },
    ]
    for (const fields of bad) {
      const files = sampleExtension({})
      files["package.json"] = JSON.stringify({ ...JSON.parse(files["package.json"]!), ...fields })
      expect(() => store.installVsix(vsix(files), "vsix")).toThrow()
    }
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep")
    expect(readFileSync(join(store.root, "extensions.json"), "utf8")).toBe(before)
    expect(readdirSync(store.root).sort()).toEqual(["extensions.json", "test.good-1.0.0"])
  })

  test("semver-like versions and VS Code names are accepted", () => {
    const store = fresh()
    const installed = store.installVsix(vsix(sampleExtension({ publisher: "My-Pub", name: "x1-y", version: "1.2.3-beta.1+build.5" })), "vsix")
    expect(installed.manifest.path).toBe(join(store.root, "my-pub.x1-y-1.2.3-beta.1+build.5"))
  })

  test("an extensions.json entry that points outside the folder is never removed", () => {
    const parent = mkdtempSync(join(tmpdir(), "vstui-store-parent-"))
    const store = new ExtensionStore(join(parent, "extensions"))
    mkdirSync(store.root)
    const victim = join(parent, "victim")
    mkdirSync(victim)
    writeFileSync(join(victim, "keep.txt"), "keep")
    const entry = { identifier: { id: "test.hello" }, version: "0.1.0", relativeLocation: "../victim", metadata: { installedTimestamp: 1, source: "vsix" } }
    writeFileSync(join(store.root, "extensions.json"), JSON.stringify([entry]))
    expect(() => store.installVsix(vsix(sampleExtension({})), "vsix")).toThrow("outside")
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("keep")
  })
})

