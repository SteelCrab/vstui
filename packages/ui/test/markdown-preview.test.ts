import { afterEach, describe, expect, test } from "bun:test"
import { ImageRenderable, NativeImage, TextAttributes, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, type TestRendererSetup } from "@opentui/core/testing"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { MarkdownPreview, PreviewView, type PreviewSources } from "../src/markdown-preview"
import { DEFAULT_MARKDOWN_SETTINGS } from "../src/markdown-render"
import { applyTheme, color, theme } from "../src/theme"
import { builtinThemes, loadTheme } from "../src/color-theme"
import type { KeyInput } from "../src/keymap"

const key = (name: string, mods: Partial<KeyInput> = {}): KeyInput => ({ name, sequence: "", ctrl: false, shift: false, meta: false, option: false, ...mods })

const sources = (extra: Partial<PreviewSources> = {}): PreviewSources => ({ settings: () => DEFAULT_MARKDOWN_SETTINGS, ...extra })

function preview(text: string, width = 30, height = 5, extra: Partial<PreviewSources> = {}): MarkdownPreview {
  const p = new MarkdownPreview("/ws/doc.md", false, sources(extra))
  p.resize(width, height)
  p.setText(text, 1)
  return p
}

const LONG = Array.from({ length: 40 }, (_, i) => `para ${i}`).join("\n\n")

describe("MarkdownPreview", () => {
  test("the title names the file, and a locked preview as VS Code does", () => {
    const p = preview("x")
    expect(p.title()).toBe("Preview doc.md")
    p.locked = true
    expect(p.title()).toBe("[Preview] doc.md")
  })

  test("arrows, pages, Home and End scroll within the document", () => {
    const p = preview(LONG, 30, 10)
    expect(p.key(key("down"))).toEqual({ kind: "scrolled" })
    expect(p.scroll).toBe(1)
    p.key(key("pagedown"))
    expect(p.scroll).toBe(10)
    p.key(key("end"))
    expect(p.scroll).toBe(p.doc.lines.length - 10)
    expect(p.key(key("down"))).toBeNull()
    p.key(key("home"))
    expect(p.scroll).toBe(0)
    expect(p.key(key("up"))).toBeNull()
    p.key(key("space"))
    expect(p.scroll).toBe(9)
  })

  test("Tab and Shift+Tab move between links and scroll to them; Enter follows the focused one", () => {
    const p = preview(`[a](a.md)\n\n${LONG}\n\n[b](https://b.example)`, 30, 5)
    expect(p.key(key("return"))).toBeNull()
    p.key(key("tab"))
    expect(p.focusedLink).toBe(0)
    p.key(key("tab"))
    expect(p.focusedLink).toBe(1)
    expect(p.scroll).toBe(p.doc.links[1]!.row - 4)
    expect(p.key(key("enter"))).toEqual({ kind: "follow", link: 1, ctrl: false })
    p.key(key("tab"))
    expect(p.focusedLink).toBe(0)
    expect(p.scroll).toBe(0)
    p.key(key("tab", { shift: true }))
    expect(p.focusedLink).toBe(1)
  })

  test("a new text keeps the scroll; a new width lays out again", () => {
    const p = preview(LONG, 30, 5)
    p.scrollTo(20)
    p.setText(`${LONG}\n\nmore`, 2)
    expect(p.scroll).toBe(20)
    expect(p.version).toBe(2)
    expect(p.resize(10, 5)).toBe(true)
    expect(p.doc.width).toBe(10)
    expect(p.resize(10, 7)).toBe(false)
    p.setText("short", 3)
    expect(p.scroll).toBe(0)
  })

  test("the top line and a source line, through the scroll map", () => {
    const p = preview("# A\n\none\n\ntwo\n\nthree", 30, 3)
    p.revealLine(4)
    expect(p.scroll).toBe(5)
    expect(p.topLine()).toBe(4)
  })

  test("a fragment scrolls to its heading", () => {
    const p = preview(`# Top\n\n${LONG}\n\n## Last Part\n\nend\n\n${LONG}`, 30, 5)
    expect(p.revealFragment("last-part")).toBe(true)
    expect(p.scroll).toBe(p.doc.headings[1]!.row)
    expect(p.revealFragment("nope")).toBe(false)
  })

  test("links under a cell, and the rows of the editor's line", () => {
    const p = preview("see [here](x.md) now\n\nline\ntwo", 30, 5)
    expect(p.linkAt(0, 4)).toBe(0)
    expect(p.linkAt(0, 7)).toBe(0)
    expect(p.linkAt(0, 9)).toBe(-1)
    expect(p.linkAt(0, 1)).toBe(-1)
    p.cursorLine = 3
    expect(p.markedRows()).toEqual({ from: 2, to: 3 })
    p.cursorLine = 1
    expect(p.markedRows()).toBeNull()
  })
})

describe("PreviewView", () => {
  let t: TestRendererSetup | null = null
  afterEach(async () => {
    applyTheme(loadTheme(builtinThemes()[0]!))
    await t?.dispose()
    t = null
  })

  async function view(p: MarkdownPreview, size = { width: 32, height: 6 }) {
    t = await createTestRenderer(size)
    const events = { clicks: [] as unknown[], doubles: [] as number[][], scrolls: [] as number[], sizes: [] as unknown[] }
    const v = new PreviewView(t.renderer, {
      click: (row, col, ctrl) => events.clicks.push([row, col, ctrl]),
      doubleClick: (row, col) => events.doubles.push([row, col]),
      scroll: (lines) => events.scrolls.push(lines),
      resize: (w, h) => events.sizes.push([w, h]),
    })
    v.preview = p
    v.hasFocus = true
    t.renderer.root.add(v)
    await t.renderOnce()
    await Bun.sleep(0)
    return { t, v, events }
  }

  /** The span that holds `text` on screen. */
  function span(t: TestRendererSetup, text: string) {
    for (const line of t.captureSpans().lines) for (const s of line.spans) if (s.text.includes(text)) return s
    throw new Error(`${text} not on screen:\n${t.captureCharFrame()}`)
  }

  test("draws the document with a margin, in the theme's preview colors", async () => {
    const { t, events } = await view(preview("# Head\n\n`code` [link](x.md)\n\n> quote", 30, 6))
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]).toBe(` Head${" ".repeat(27)}`)
    expect(span(t, "code").fg.equals(color(theme.textPreformatFg))).toBe(true)
    expect(span(t, "code").bg.equals(color(theme.textPreformatBg))).toBe(true)
    expect(span(t, "link").fg.equals(color(theme.textLink))).toBe(true)
    expect(span(t, "Head").attributes & TextAttributes.BOLD).toBeTruthy()
    // Headings take the theme's Markdown heading color (Dark Modern's is blue).
    expect(span(t, "Head").fg.equals(color("#569cd6"))).toBe(true)
    expect(span(t, "quote").bg.equals(color(theme.textBlockQuoteBg))).toBe(true)
    expect(span(t, "▎").fg.equals(color(theme.textBlockQuoteBorder))).toBe(true)
    // The view's text area: the margins are left out.
    expect(events.sizes).toEqual([[30, 6]])
  })

  test("the focused link stands out; a theme switch redraws in the new colors", async () => {
    const p = preview("[link](x.md)", 30, 6)
    p.key(key("tab"))
    const { t } = await view(p)
    expect(span(t, "link").attributes & TextAttributes.UNDERLINE).toBeTruthy()
    expect(span(t, "link").fg.equals(color(theme.textLinkActive))).toBe(true)
    applyTheme(loadTheme(builtinThemes().find((x) => x.label === "Light Modern")!))
    await t.renderOnce()
    expect(span(t, "link").fg.equals(color(theme.textLinkActive))).toBe(true)
    expect(theme.textLinkActive).toBe("#005fb8")
  })

  test("rules take textSeparator.foreground; one the eye cannot tell from the background takes VS Code's default", async () => {
    const { t } = await view(preview("# Head\n\n---", 30, 6))
    // Dark Modern's #21262D on #1F1F1F: 18% white over the background instead.
    expect(theme.textSeparator).toBe("#21262d")
    expect(span(t, "───").fg.equals(color("#474747"))).toBe(true)
    // Light Modern's on white shows as it is.
    applyTheme(loadTheme(builtinThemes().find((x) => x.label === "Light Modern")!))
    await t.renderOnce()
    expect(span(t, "───").fg.equals(color("#21262d"))).toBe(true)
  })

  test("code blocks fill their background; highlighted code takes the token colors", async () => {
    const highlight = () => [[{ start: 0, end: 2, style: "keyword" }]]
    const { t } = await view(preview("```rust\nfn x\n```", 30, 6, { highlight }))
    expect(span(t, "fn").bg.equals(color(theme.textCodeBlockBg))).toBe(true)
    expect(span(t, " x").bg.equals(color(theme.textCodeBlockBg))).toBe(true)
  })

  test("clicks, double clicks and the wheel are reported by row and column", async () => {
    const { t, events } = await view(preview(LONG, 30, 6))
    await t.mockMouse.click(5, 2)
    await Bun.sleep(5)
    await t.mockMouse.click(5, 2)
    await t.mockMouse.click(3, 4, 0, { modifiers: { ctrl: true } })
    await t.mockMouse.scroll(3, 3, "down")
    // The second press of a double click is no click of its own.
    expect(events.clicks).toEqual([
      [2, 4, false],
      [4, 2, true],
    ])
    expect(events.doubles).toEqual([[2, 4]])
    expect(events.scrolls).toEqual([3])
  })

  test("a double click does nothing more after a press on a link, or when the text or the scroll changed in between", async () => {
    const p = preview(`[link](x.md) here\n\n${LONG}`, 30, 6)
    const { t, v, events } = await view(p)
    // On a link: the first press follows it; the second press does nothing.
    await t.mockMouse.doubleClick(2, 0)
    expect(events.clicks).toEqual([[0, 1, false]])
    expect(events.doubles).toEqual([])
    // The text changed between the presses.
    await t.mockMouse.click(5, 2)
    p.setText(`other\n\n${LONG}`, 2)
    await t.mockMouse.click(5, 2)
    // The scroll changed between the presses.
    await t.mockMouse.click(5, 3)
    p.scrollTo(p.scroll + 1)
    await t.mockMouse.click(5, 3)
    expect(events.clicks).toEqual([
      [0, 1, false],
      [2, 4, false],
      [3, 4, false],
    ])
    expect(events.doubles).toEqual([])
    // Else a double click is one.
    await t.mockMouse.doubleClick(5, 4)
    expect(events.doubles).toEqual([[4, 4]])
    // A key between two presses (the workbench tells the view): two clicks.
    events.clicks.length = 0
    await t.mockMouse.click(5, 1)
    v.forgetPress()
    await t.mockMouse.click(5, 1)
    expect(events.clicks).toEqual([
      [1, 4, false],
      [1, 4, false],
    ])
    expect(events.doubles).toEqual([[4, 4]])
  })

  test("an error wraps over rows, so its cause shows in a narrow view", async () => {
    const p = preview("x", 30, 6)
    p.error = "Could not read /ws/some/deeply/nested/folder/notes.md: it is larger than 16 MB."
    const { t } = await view(p)
    const text = t
      .captureCharFrame()
      .split("\n")
      .map((r) => r.trim())
      .join(" ")
    expect(text).toContain("Could not read /ws/some/deeply/nested/folder/ notes.md: it is larger than 16 MB.")
    expect(span(t, "Could not").fg.equals(color(theme.error))).toBe(true)
  })

  test("the editor's line is marked in the margin", async () => {
    const p = preview("one\n\ntwo", 30, 6)
    p.cursorLine = 2
    const { t } = await view(p)
    const rows = t.captureCharFrame().split("\n")
    expect(rows[0]![0]).toBe(" ")
    expect(rows[2]![0]).toBe("▎")
  })

  test("with Kitty graphics a local image draws inline, and scrolls with the text", async () => {
    const png = readFileSync(join(import.meta.dir, "../assets/icons/explorer.png"))
    const image = NativeImage.decode(png)
    const p = preview("top\n\n![icon](icon.png)\n\nbottom\n\nx\n\ny\n\nz\n\nw\n\nv", 30, 8, { imageSize: () => ({ width: 64, height: 64 }), image: () => image })
    const { t, v } = await view(p, { width: 32, height: 8 })
    setRendererCapabilities(t.renderer, { kitty_graphics: true })
    expect(v.imagesEnabled()).toBe(true)
    p.relayout()
    const placed = async () => {
      for (let i = 0; i < 3; i++) await t!.renderOnce()
      const out: number[][] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable && node.source !== undefined) out.push([node.x, node.y, node.width, node.height])
        for (const child of node.getChildren()) walk(child as Renderable)
      }
      walk(t!.renderer.root)
      return out
    }
    expect(p.doc.images[0]).toMatchObject({ row: 2, col: 0, cols: 8, rows: 4 })
    expect(await placed()).toEqual([[1, 2, 8, 4]])
    p.scrollTo(4)
    expect(await placed()).toEqual([[1, 0, 8, 2]])
    p.scrollTo(6)
    expect(await placed()).toEqual([])
    image.dispose()
  })
})
