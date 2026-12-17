import { describe, expect, test } from "bun:test"
import { EditorGroup } from "../src/editor-group"
import { MarkdownPreview } from "../src/markdown-preview"
import { DEFAULT_MARKDOWN_SETTINGS } from "../src/markdown-render"

const preview = (path: string) => new MarkdownPreview(path, false, { settings: () => DEFAULT_MARKDOWN_SETTINGS })

describe("EditorGroup", () => {
  test("buffers get a tab at the end; showing one again activates its tab", () => {
    const g = new EditorGroup()
    expect(g.current()).toBeUndefined()
    expect(g.bufferId()).toBeNull()
    g.showBuffer(1)
    g.showBuffer(2)
    expect(g.bufferId()).toBe(2)
    g.showBuffer(1)
    expect([g.active, g.bufferId(), g.entries.length]).toEqual([0, 1, 2])
  })

  test("a preview opens right after the active tab and becomes active", () => {
    const g = new EditorGroup()
    g.showBuffer(1)
    g.showBuffer(2)
    g.showBuffer(1)
    const p = preview("/a.md")
    g.addPreview(p)
    expect(g.entries.map((e) => (e.kind === "buffer" ? e.bufferId : "p"))).toEqual([1, "p", 2])
    expect(g.preview()).toBe(p)
    expect(g.bufferId()).toBeNull()
    expect(g.previews()).toEqual([p])
  })

  test("activate wraps around; removing a tab keeps a neighbour active", () => {
    const g = new EditorGroup()
    for (const id of [1, 2, 3]) g.showBuffer(id)
    g.activate(3)
    expect(g.bufferId()).toBe(1)
    g.activate(-1)
    expect(g.bufferId()).toBe(3)
    g.removeBuffer(3)
    expect(g.bufferId()).toBe(2)
    g.activate(0)
    g.removeBuffer(2)
    expect(g.bufferId()).toBe(1)
    const p = preview("/b.md")
    g.addPreview(p)
    g.removePreview(p)
    expect(g.bufferId()).toBe(1)
    g.removeBuffer(1)
    expect([g.active, g.current()]).toEqual([-1, undefined])
  })
})
