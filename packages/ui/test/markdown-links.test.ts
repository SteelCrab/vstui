import { describe, expect, test } from "bun:test"
import { imagePath, isMarkdownPath, lineFragment, resolveLink, Slugs, slugify, slugMatches } from "../src/markdown-links"

describe("slugify", () => {
  test("VS Code's GitHub slugs: lower case, dashes for white space, no punctuation", () => {
    expect(slugify("Hello World")).toBe("hello-world")
    expect(slugify("  What's new? (v1.2)  ")).toBe("whats-new-v12")
    expect(slugify("--Lead and trail--")).toBe("lead-and-trail")
    expect(slugify("API / Usage: `run`")).toBe("api--usage-run")
    expect(slugify("Ünïcode Héading")).toBe(encodeURI("ünïcode-héading"))
    expect(slugify("한국어 제목")).toBe(encodeURI("한국어-제목"))
  })

  test("repeated headings get -1, -2", () => {
    const slugs = new Slugs()
    expect(["Intro", "Intro", "Other", "Intro"].map((h) => slugs.next(h))).toEqual(["intro", "intro-1", "other", "intro-2"])
  })

  test("a fragment matches as written, in any case, or percent-decoded", () => {
    expect(slugMatches("hello-world", "Hello-World")).toBe(true)
    expect(slugMatches(slugify("héllo"), "h%C3%A9llo")).toBe(true)
    expect(slugMatches(slugify("héllo"), "héllo")).toBe(true)
    expect(slugMatches("hello", "hell")).toBe(false)
  })
})

describe("resolveLink", () => {
  const doc = "/ws/docs/guide.md"
  const root = "/ws"

  test("a fragment is a heading of the same document", () => {
    expect(resolveLink("#install", doc, root)).toEqual({ kind: "anchor", fragment: "install" })
  })

  test("relative and workspace-absolute paths, with fragments and percent escapes", () => {
    expect(resolveLink("other.md#setup", doc, root)).toEqual({ kind: "markdown", path: "/ws/docs/other.md", fragment: "setup" })
    expect(resolveLink("../README.md", doc, root)).toEqual({ kind: "markdown", path: "/ws/README.md", fragment: null })
    expect(resolveLink("/src/main.rs#L12", doc, root)).toEqual({ kind: "file", path: "/ws/src/main.rs", fragment: "L12" })
    expect(resolveLink("my%20notes.txt?x=1", doc, root)).toEqual({ kind: "file", path: "/ws/docs/my notes.txt", fragment: null })
    expect(resolveLink("file:///ws/a.md", doc, root)).toEqual({ kind: "markdown", path: "/ws/a.md", fragment: null })
  })

  test("control characters that percent escapes or character references decode to are dropped", () => {
    expect(resolveLink("a%1b[31mb.md#x%1b", doc, root)).toEqual({ kind: "markdown", path: "/ws/docs/a[31mb.md", fragment: "x%1b" })
    expect(resolveLink("file:///ws/a%07%c2%9b.txt", doc, root)).toEqual({ kind: "file", path: "/ws/a.txt", fragment: null })
    expect(imagePath("img%1b.png", doc, root)).toBe("/ws/docs/img.png")
    // A link of raw HTML, decoded from &#x1b; before it gets here.
    expect(resolveLink("https://e.com/\u001b[2J", doc, root)).toEqual({ kind: "external", url: "https://e.com/[2J" })
    expect(resolveLink("x\u001b.md", doc, root)).toEqual({ kind: "markdown", path: "/ws/docs/x.md", fragment: null })
  })

  test("web and mail links are external; any other scheme is refused", () => {
    expect(resolveLink("https://example.com/a?b#c", doc, root)).toEqual({ kind: "external", url: "https://example.com/a?b#c" })
    expect(resolveLink("HTTP://example.com", doc, root)).toEqual({ kind: "external", url: "HTTP://example.com" })
    expect(resolveLink("mailto:a@example.com", doc, root)).toEqual({ kind: "external", url: "mailto:a@example.com" })
    for (const href of ["command:workbench.action.terminal.new", "javascript:alert(1)", "vscode://x", "data:text/html,hi", "ftp://x"]) {
      const target = resolveLink(href, doc, root)
      expect(target.kind).toBe("refused")
    }
    expect(resolveLink("   ", doc, root).kind).toBe("refused")
  })

  test("line fragments as VS Code writes them", () => {
    expect(lineFragment("L12")).toEqual({ line: 11, col: 0 })
    expect(lineFragment("l3,5")).toEqual({ line: 2, col: 4 })
    expect(lineFragment("intro")).toBeNull()
    expect(lineFragment("L0")).toBeNull()
  })

  test("Markdown files by extension", () => {
    expect(["a.md", "b.markdown", "C.MD", "d.mdx", "e.txt", "md"].map(isMarkdownPath)).toEqual([true, true, true, false, false, false])
  })
})

describe("imagePath", () => {
  test("local images resolve next to the document; remote ones have no path", () => {
    expect(imagePath("img/a.png", "/ws/docs/x.md", "/ws")).toBe("/ws/docs/img/a.png")
    expect(imagePath("/assets/logo.png", "/ws/docs/x.md", "/ws")).toBe("/ws/assets/logo.png")
    expect(imagePath("a%20b.png", "/ws/x.md", "/ws")).toBe("/ws/a b.png")
    expect(imagePath("file:///tmp/a.png", "/ws/x.md", "/ws")).toBe("/tmp/a.png")
    for (const src of ["//img.shields.io/x.svg", "https://img.shields.io/x.svg", "http://x/a.png", "data:image/png;base64,AAAA", "", "  "]) {
      expect(imagePath(src, "/ws/x.md", "/ws")).toBeNull()
    }
  })
})
