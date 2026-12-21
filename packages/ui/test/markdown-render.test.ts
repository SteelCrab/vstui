import { afterEach, describe, expect, test } from "bun:test"
import { TextAttributes } from "@opentui/core"
import {
  DEFAULT_MARKDOWN_SETTINGS,
  layoutMarkdown,
  lineForRow,
  markdownHeadings,
  MAX_INLINE_IMAGES,
  MAX_ROWS,
  MAX_TABLE_ROWS,
  parseMarkdown,
  renderMarkdown,
  rowForLine,
  type LayoutOptions,
  type MarkdownSettings,
  type PreviewDoc,
  type Segment,
} from "../src/markdown-render"
import { setMessages } from "../src/l10n"

const render = (src: string, width = 30, options: Partial<LayoutOptions> = {}, settings: Partial<MarkdownSettings> = {}) =>
  renderMarkdown(src, { ...DEFAULT_MARKDOWN_SETTINGS, ...settings }, { width, ...options })

/** The rows as plain text, without trailing blanks. */
const rows = (doc: PreviewDoc) => doc.lines.map((l) => l.segments.map((s) => s.text).join("").trimEnd())

/** The first segment whose text contains `text`. */
function seg(doc: PreviewDoc, text: string): Segment {
  for (const line of doc.lines) for (const s of line.segments) if (s.text.includes(text)) return s
  throw new Error(`no segment with ${text}: ${JSON.stringify(rows(doc))}`)
}

/** The row that contains `text`. */
const rowOf = (doc: PreviewDoc, text: string) => rows(doc).findIndex((r) => r.includes(text))

describe("paragraphs", () => {
  test("wrap at spaces to the width and reflow at another width", () => {
    const src = "The quick brown fox jumps over the lazy dog and runs away.\n"
    expect(rows(render(src, 20))).toEqual(["The quick brown fox", "jumps over the lazy", "dog and runs away."])
    expect(rows(render(src, 40))).toEqual(["The quick brown fox jumps over the lazy", "dog and runs away."])
    for (const row of rows(render(src, 9))) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(9)
  })

  test("a word longer than the width is cut across rows; wide chars count two cells", () => {
    expect(rows(render("abcdefghijklmnop", 6))).toEqual(["abcdef", "ghijkl", "mnop"])
    const cjk = rows(render("한국어로 쓴 아주 긴 문장입니다", 8))
    for (const row of cjk) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(8)
    expect(cjk.join("").replace(/ /g, "")).toBe("한국어로쓴아주긴문장입니다")
  })

  test("a soft break is a space; markdown.preview.breaks makes it a line break; hard breaks break", () => {
    expect(rows(render("one\ntwo"))).toEqual(["one two"])
    expect(rows(render("one\ntwo", 30, {}, { breaks: true }))).toEqual(["one", "two"])
    expect(rows(render("one  \ntwo\\\nthree"))).toEqual(["one", "two", "three"])
  })

  test("blocks are apart by one blank row", () => {
    expect(rows(render("a\n\nb\n\n\n\nc"))).toEqual(["a", "", "b", "", "c"])
  })

  test("emphasis, strikethrough and inline code have their own looks", () => {
    const doc = render("*it* **bold** ~~gone~~ `code` ***both***")
    expect(seg(doc, "it").attrs & TextAttributes.ITALIC).toBeTruthy()
    expect(seg(doc, "bold").attrs & TextAttributes.BOLD).toBeTruthy()
    expect(seg(doc, "gone").attrs & TextAttributes.STRIKETHROUGH).toBeTruthy()
    expect(seg(doc, "code").role).toBe("code")
    expect(seg(doc, "both").attrs & (TextAttributes.BOLD | TextAttributes.ITALIC)).toBe(TextAttributes.BOLD | TextAttributes.ITALIC)
    expect(rows(doc)).toEqual(["it bold gone code both"])
  })

  test("a wide char that does not fit the rest of a row starts the next row", () => {
    const doc = render(`a${"漢".repeat(10)}`, 6)
    for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(6)
    expect(rows(doc).join("")).toBe(`a${"漢".repeat(10)}`)
  })

  test("control characters from character references, percent escapes and alt text never reach the terminal", () => {
    const src = [
      "a &#x1b;[31m b &#27; c &#x9b; d",
      "<div>x &#x1b;[31m y &#x07; z &#x85;</div>",
      '<img alt="&#x1b;[2J" src="&#x1b;.png"> <a href="&#x1b;x.md">html</a>',
      "https://example.com/%1b[31m and <https://example.com/%07x>",
      "![&#x1b;x &amp; y](a.png)",
    ].join("\n\n")
    const doc = render(src, 80)
    const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/
    for (const row of rows(doc)) expect(row).not.toMatch(controls)
    for (const link of doc.links) expect(link.href).not.toMatch(controls)
    for (const ref of doc.imageRefs) expect(ref).not.toMatch(controls)
    expect(rows(doc).join("\n")).toContain("[31m")
    // Alt text shows as text, its references decoded.
    expect(rows(doc).at(-1)).toBe("[image: \ufffdx & y] a.png")
  })

  test("control characters never reach the terminal", () => {
    const doc = render("a\u001b[31mred\u0007 b\u009b\n\n```\nx\u001b]0;t\u0007\n```")
    for (const row of rows(doc)) expect(row).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/)
    expect(rows(doc)[0]).toContain("[31mred")
  })
})

describe("chars of more than one code point", () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
  const graphemes = (s: string) => Array.from(segmenter.segment(s), (g) => g.segment)
  const FAMILY = "👨‍👩‍👧"

  /** Every row fits; no segment starts or ends inside a grapheme of `units`. */
  function check(doc: PreviewDoc, width: number, units: string[]) {
    for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(width)
    for (const line of doc.lines) {
      for (const s of line.segments) for (const g of graphemes(s.text)) if (/\p{Extended_Pictographic}|‍|️/u.test(g)) expect(units).toContain(g)
    }
  }

  test("emoji with a variation selector wrap at the width and stay whole", () => {
    const doc = render("☺️".repeat(40), 20)
    check(doc, 20, ["☺️"])
    expect(rows(doc).join("")).toBe("☺️".repeat(40))
  })

  test("ZWJ sequences are never split", () => {
    const doc = render(`${FAMILY.repeat(20)} and ${"✔️".repeat(9)}`, 9)
    check(doc, 9, [FAMILY, "✔️"])
    expect(rows(doc).join("").replace(/ /g, "")).toBe(`${FAMILY.repeat(20)}and${"✔️".repeat(9)}`)
  })

  test("a code block of emoji is cut at the width; tabs after them still line up", () => {
    const doc = render(`    ${"✔️".repeat(30)}${FAMILY.repeat(10)}\n\n    ✔️\tx\n`, 21)
    check(doc, 21, [FAMILY, "✔️"])
    expect(rows(doc).join("").replace(/ /g, "")).toContain(`${"✔️".repeat(30)}${FAMILY.repeat(10)}`)
    // ✔️ is two cells: the tab goes on to column 4.
    expect(rows(doc).at(-1)).toBe(" ✔️  x")
  })

  test("a table cell of emoji fits its column and the table its width", () => {
    const src = `| a | b |\n|-|-|\n| ${"✔️".repeat(30)} | ${"x ".repeat(40)} |\n| ${FAMILY.repeat(12)} | y |\n`
    const doc = render(src, 30)
    check(doc, 30, [FAMILY, "✔️"])
    const text = rows(doc).join("")
    expect(text.split("✔️").length - 1).toBe(30)
    expect(text.split(FAMILY).length - 1).toBe(12)
  })
})

describe("headings", () => {
  test("bold in the heading color; H1 and H2 have a rule below, as VS Code's preview", () => {
    const doc = render("# One\n\n## Two\n\n### Three\n\ntext", 12)
    expect(rows(doc)).toEqual(["One", "────────────", "", "Two", "────────────", "", "Three", "", "text"])
    expect(seg(doc, "One").role).toBe("heading")
    expect(seg(doc, "One").attrs & TextAttributes.BOLD).toBeTruthy()
    expect(seg(doc, "Three").role).toBe("heading")
    expect(seg(doc, "────").role).toBe("separator")
  })

  test("headings know their slugs and rows, for anchors and the outline", () => {
    const doc = render("# Intro\n\ntext\n\n## Intro\n\n## Use `x` now")
    expect(doc.headings.map((h) => [h.slug, h.row, h.line, h.level, h.text])).toEqual([
      ["intro", 0, 0, 1, "Intro"],
      ["intro-1", 5, 4, 2, "Intro"],
      ["use-x-now", 8, 6, 2, "Use x now"],
    ])
    expect(markdownHeadings("# A\n\n```\n# not\n```\nB\n-\n")).toEqual([
      { text: "A", level: 1, line: 0, slug: "a" },
      { text: "B", level: 2, line: 5, slug: "b" },
    ])
  })
})

describe("lists", () => {
  test("bullets by depth, numbers from the list's start, continuation rows aligned", () => {
    const doc = render("- one\n  - two\n    - three\n- four\n\n3. a\n4. long item that wraps here\n", 20)
    expect(rows(doc)).toEqual(["• one", "  ◦ two", "    ▪ three", "• four", "", "3. a", "4. long item that", "   wraps here"])
    expect(seg(doc, "•").role).toBe("bullet")
  })

  test("a loose list has blank rows between items; a tight one does not", () => {
    expect(rows(render("- a\n\n- b\n"))).toEqual(["• a", "", "• b"])
    expect(rows(render("- a\n- b\n\nafter"))).toEqual(["• a", "• b", "", "after"])
  })

  test("task list items show their box instead of a bullet", () => {
    expect(rows(render("- [ ] todo\n- [x] done\n- [X] also\n- [y] no"))).toEqual(["[ ] todo", "[x] done", "[x] also", "• [y] no"])
  })

  test("an ordered list counts up from its start, whatever numbers its items have", () => {
    expect(rows(render("1. a\n1. b\n1. c"))).toEqual(["1. a", "2. b", "3. c"])
    expect(rows(render("3. a\n7. b"))).toEqual(["3. a", "4. b"])
    expect(rows(render("1) a\n1) b"))).toEqual(["1) a", "2) b"])
  })

  test("a task item in an ordered list keeps its number before the box", () => {
    expect(rows(render("1. [ ] c\n2. [x] d"))).toEqual(["1. [ ] c", "2. [x] d"])
  })

  test("each task records its state, source line and the cell of its box", () => {
    const doc = render("Intro\n\n- [ ] open\n- [x] done\n  - [X] nested\n\n1. [x] first\n\n> - [ ] quoted\n", 40)
    expect(doc.tasks).toEqual([
      { done: false, line: 2, row: 2, col: 0 },
      { done: true, line: 3, row: 3, col: 0 },
      { done: true, line: 4, row: 4, col: 4 },
      { done: true, line: 6, row: 6, col: 3 },
      { done: false, line: 8, row: 8, col: 2 },
    ])
    expect(doc.tasks.map(task => rows(doc)[task.row]!.slice(task.col, task.col + 3))).toEqual(["[ ]", "[x]", "[x]", "[x]", "[ ]"])
  })

  test("a list in a quote and a quote in a list", () => {
    expect(rows(render("> - a\n> - b\n\n- item\n\n  > quoted\n"))).toEqual(["▎ • a", "▎ • b", "", "• item", "", "  ▎ quoted"])
  })
})

describe("block quotes", () => {
  test("a bar per level and the quote background behind the text", () => {
    const doc = render("> outer\n>\n> > inner\n", 20)
    expect(rows(doc)).toEqual(["▎ outer", "▎", "▎ ▎ inner"])
    expect(seg(doc, "▎").role).toBe("quoteBar")
    const inner = doc.lines[2]!
    expect(inner.fills).toEqual([
      { role: "quote", from: 0, to: 20 },
      { role: "quote", from: 2, to: 20 },
    ])
  })
})

describe("code blocks", () => {
  test("a padded block with the code block background; tabs expand; long rows wrap", () => {
    const doc = render("```\nlet a = 1;\n\tb();\nxxxxxxxxxxxxxxxxxxxxxxxxxx\n```", 20)
    expect(rows(doc)).toEqual([" let a = 1;", "     b();", " xxxxxxxxxxxxxxxxxx", " xxxxxxxx"])
    for (const line of doc.lines) expect(line.fills).toEqual([{ role: "codeBlock", from: 0, to: 20 }])
    expect(seg(doc, "let").role).toBe("codeBlock")
  })

  test("fenced code takes the highlighter's styles and asks for them", () => {
    const highlight = (language: string, code: string) =>
      language === "rust" && code === "fn main() {}\nlet x;\n"
        ? [[{ start: 0, end: 2, style: "keyword" }], [{ start: 0, end: 3, style: "keyword" }]]
        : undefined
    const doc = render("```rust\nfn main() {}\nlet x;\n```\n\n```text\nplain\n```\n\n    indented\n", 30, { highlight })
    expect(seg(doc, "fn").syntax).toBe("keyword")
    expect(seg(doc, "let").syntax).toBe("keyword")
    expect(seg(doc, " main() {}").syntax).toBeUndefined()
    expect(seg(doc, "plain").syntax).toBeUndefined()
    expect(rows(doc)).toContain(" indented")
    expect(doc.fences).toEqual([
      { language: "rust", code: "fn main() {}\nlet x;\n", row: 0 },
      { language: "text", code: "plain\n", row: 3 },
    ])
  })
})

describe("tables", () => {
  test("box-drawing borders, a bold header and column alignment", () => {
    const doc = render("| Name | Qty | Mid |\n|:-|-:|:-:|\n| apple | 3 | x |\n| kiwi | 12 | yy |\n", 40)
    expect(rows(doc)).toEqual([
      "┌───────┬─────┬─────┐",
      "│ Name  │ Qty │ Mid │",
      "├───────┼─────┼─────┤",
      "│ apple │   3 │  x  │",
      "│ kiwi  │  12 │ yy  │",
      "└───────┴─────┴─────┘",
    ])
    expect(seg(doc, "Name").attrs & TextAttributes.BOLD).toBeTruthy()
    expect(seg(doc, "┌").role).toBe("border")
  })

  test("a wide table wraps its cells to fit, with rules between rows", () => {
    const doc = render("| a | b |\n|-|-|\n| one two three four five six | x |\n| y | z |\n", 20)
    for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(20)
    expect(rows(doc)).toEqual([
      "┌──────────────┬───┐",
      "│ a            │ b │",
      "├──────────────┼───┤",
      "│ one two      │ x │",
      "│ three four   │   │",
      "│ five six     │   │",
      "├──────────────┼───┤",
      "│ y            │ z │",
      "└──────────────┴───┘",
    ])
  })

  test("columns that do not fit are cut with …; inline marks and links stay", () => {
    const head = Array.from({ length: 12 }, (_, i) => `c${i}`)
    const src = `| ${head.join(" | ")} |\n|${head.map(() => "-").join("|")}|\n| [l](x.md) | **b** |${" v |".repeat(10)}\n`
    const doc = render(src, 30)
    for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(30)
    expect(rows(doc)[1]).toContain("…")
    expect(seg(doc, "l").role).toBe("link")
    expect(seg(doc, "b").attrs & TextAttributes.BOLD).toBeTruthy()
  })

  test("only so many rows of a huge table show", () => {
    const body = "| 1 | 2 |\n".repeat(MAX_TABLE_ROWS + 50)
    const doc = render(`| a | b |\n|-|-|\n${body}`, 30)
    expect(rows(doc).at(-1)).toBe("… 50 more rows")
  })
})

describe("other blocks", () => {
  test("a horizontal rule spans the width", () => {
    const doc = render("a\n\n---\n\nb", 10)
    expect(rows(doc)).toEqual(["a", "", "──────────", "", "b"])
    expect(seg(doc, "─").role).toBe("separator")
  })

  test("front matter is hidden by default and shown as a code block with show", () => {
    const src = "---\ntitle: Hi\ntags: [a]\n---\n# Doc\n"
    expect(rows(render(src))).toEqual(["Doc", "─".repeat(30)])
    const shown = render(src, 30, {}, { frontMatter: "show" })
    expect(rows(shown).slice(0, 3)).toEqual([" title: Hi", " tags: [a]", ""])
    expect(shown.lines[0]!.fills[0]!.role).toBe("codeBlock")
    // The heading keeps its source line either way.
    expect(render(src).headings[0]!.line).toBe(4)
  })

  test("raw HTML shows its text: tags go, <br> breaks, details shows its summary, scripts never", () => {
    const src = "<div align=\"center\">\n<b>Big</b> &amp; small<br>next\n<script>alert(1)</script>\n</div>\n\n<details>\n<summary>More</summary>\n\nhidden text\n\n</details>\n\nan <em>inline</em> tag<br/>broken <!-- c --> <a href=\"x.md\">link</a>\n"
    const doc = render(src)
    expect(rows(doc)).toEqual(["Big & small", "next", "", "▾ More", "", "hidden text", "", "an inline tag", "broken link"])
    expect(seg(doc, "Big").attrs & TextAttributes.BOLD).toBeTruthy()
    expect(seg(doc, "inline").attrs & TextAttributes.ITALIC).toBeTruthy()
    expect(seg(doc, "link").role).toBe("link")
    expect(doc.links.map((l) => l.href)).toEqual(["x.md"])
  })

  test("math shows its TeX source in the math style, unless markdown.math.enabled is off", () => {
    const doc = render("Euler: $e^{i\\pi}+1=0$ costs $5 and $10.\n\n$$\n\\int_0^1 x\\,dx\n$$\n")
    expect(seg(doc, "e^{i\\pi}+1=0").role).toBe("math")
    expect(rows(doc)[0]).toBe("Euler: e^{i\\pi}+1=0 costs $5")
    expect(rows(doc)).toContain("  \\int_0^1 x\\,dx")
    expect(seg(doc, "\\int").role).toBe("math")
    const off = render("$x$ and $$y$$", 30, {}, { math: false })
    expect(rows(off)).toEqual(["$x$ and $$y$$"])
  })
})

describe("links", () => {
  test("links are numbered in order, with their rows; linkify finds URLs but not bare domains", () => {
    const doc = render("See [docs](docs/a.md#top) and https://example.com/x or example.com.\n\n<https://auto.link>", 40)
    expect(doc.links.map((l) => [l.href, l.row])).toEqual([
      ["docs/a.md#top", 0],
      ["https://example.com/x", 0],
      ["https://auto.link", 3],
    ])
    expect(seg(doc, "docs").link).toBe(0)
    expect(seg(doc, "https://example.com/x").link).toBe(1)
    expect(seg(doc, "docs").role).toBe("link")
    const plain = render("https://example.com/x", 40, {}, { linkify: false })
    expect(plain.links).toEqual([])
  })

  test("a link that wraps keeps one number on each of its rows", () => {
    const doc = render("[a long link text here](x.md)", 10)
    const numbered = doc.lines.flatMap((l) => l.segments.filter((s) => s.link === 0))
    expect(numbered.map((s) => s.text.trim()).join(" ")).toBe("a long link text here")
  })
})

describe("images", () => {
  test("without a size an image shows its alt text and target", () => {
    const doc = render("![Logo](img/logo.png) and ![](https://x/badge.svg)", 50)
    expect(rows(doc)).toEqual(["[image: Logo] img/logo.png and [image]", "https://x/badge.svg"])
    expect(seg(doc, "[image: Logo]").role).toBe("image")
    expect(doc.imageRefs).toEqual(["img/logo.png", "https://x/badge.svg"])
  })

  test("a data: image shows its alt text only; a long target is cut", () => {
    const data = `data:image/png;base64,${"A".repeat(5000)}`
    expect(rows(render(`![dot](${data})`, 80))).toEqual(["[image: dot]"])
    expect(rows(render(`<img alt="dot" src="${data}">`, 80))).toEqual(["[image: dot]"])
    const long = `${"dir/".repeat(50)}a.png`
    expect(rows(render(`![x](${long})`, 200))).toEqual([`[image: x] ${long.slice(0, 79)}…`])
  })

  test("an image in a link, such as a badge, shows as a part of the link", () => {
    const doc = render("[![Build](https://x/badge.svg)](https://x/ci) and <a href=\"y.md\"><img src=\"b.png\" alt=\"B\"></a>", 80)
    expect(doc.links.map((l) => l.href)).toEqual(["https://x/ci", "y.md"])
    expect(seg(doc, "[image: Build]")).toMatchObject({ role: "link", link: 0 })
    expect(seg(doc, "[image: B]")).toMatchObject({ role: "link", link: 1 })
  })

  test("an image with a size takes rows of its own, fitted to the width", () => {
    const imageSize = (src: string) => (src === "big.png" ? { width: 800, height: 400 } : src === "small.png" ? { width: 32, height: 32 } : undefined)
    const doc = render("before ![a](big.png) after\n\n<img src=\"small.png\" alt=\"s\">", 20, { imageSize, cellAspect: 2 })
    const big = doc.images[0]!
    expect([big.src, big.col, big.cols, big.rows]).toEqual(["big.png", 0, 20, 5])
    expect(rows(doc)[big.row - 1]).toBe("before")
    expect(rows(doc)[big.row + big.rows]).toBe("after")
    for (let r = big.row; r < big.row + big.rows; r++) expect(rows(doc)[r]).toBe("")
    const small = doc.images[1]!
    expect([small.src, small.cols, small.rows]).toEqual(["small.png", 4, 2])
  })

  test("only so many images draw inline; the rest show their text", () => {
    const src = Array.from({ length: MAX_INLINE_IMAGES + 5 }, (_, i) => `![i${i}](a${i}.png)`).join("\n\n")
    const doc = render(src, 30, { imageSize: () => ({ width: 16, height: 16 }) })
    expect(doc.images.length).toBe(MAX_INLINE_IMAGES)
    expect(rows(doc)).toContain(`[image: i${MAX_INLINE_IMAGES}] a${MAX_INLINE_IMAGES}.png`)
  })
})

describe("scroll map", () => {
  const src = "# Title\n\npara one\nstill one\n\n```\nc1\nc2\nc3\n```\n\nlast\n"
  const doc = render(src, 30)

  test("source lines map to rows and back through the blocks", () => {
    // Title, rule, blank, para, blank, c1 c2 c3, blank, last
    expect(rows(doc)).toEqual(["Title", "─".repeat(30), "", "para one still one", "", " c1", " c2", " c3", "", "last"])
    expect(rowForLine(doc, 0)).toBe(0)
    expect(rowForLine(doc, 2)).toBe(3)
    expect(rowForLine(doc, 6)).toBe(5)
    expect(rowForLine(doc, 8)).toBe(7)
    expect(rowForLine(doc, 11)).toBe(9)
    // A blank line between blocks goes to the next block.
    expect(rowForLine(doc, 4)).toBe(5)
    expect(rowForLine(doc, 99)).toBe(9)
    expect(lineForRow(doc, 0)).toBe(0)
    expect(lineForRow(doc, 3)).toBe(2)
    expect(lineForRow(doc, 6)).toBe(7)
    expect(lineForRow(doc, 8)).toBe(11)
    expect(lineForRow(doc, 50)).toBe(11)
  })

  test("a parse is laid out again at another width without parsing again", () => {
    const parsed = parseMarkdown(src, DEFAULT_MARKDOWN_SETTINGS)
    const narrow = layoutMarkdown(parsed, { width: 10 })
    expect(rows(narrow)[0]).toBe("Title")
    expect(rows(narrow)[1]).toBe("─".repeat(10))
    expect(rows(narrow)).toContain("para one")
    expect(lineForRow(narrow, rowOf(narrow, "still one"))).toBe(3)
  })
})

describe("hostile documents", () => {
  // CI machines are slower: these limits have a wide margin.
  const fast = (what: string, src: string, width = 80, ms = 2000) =>
    test(what, () => {
      const start = performance.now()
      const doc = render(src, width)
      expect(performance.now() - start).toBeLessThan(ms)
      expect(doc.lines.length).toBeLessThanOrEqual(MAX_ROWS + 1)
      for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(width)
    })

  fast("100k nested quotes", `${">".repeat(100_000)} deep\n`)
  fast("100k nested list markers", `${"- ".repeat(100_000)}deep\n`)
  fast("deeply indented lists keep room for their text", Array.from({ length: 60 }, (_, i) => `${"  ".repeat(i)}- item ${i}`).join("\n"), 30)
  fast("a megabyte line", "word ".repeat(200_000))
  fast("a megabyte word", "x".repeat(1_000_000))
  fast("a huge table", `|${" h |".repeat(60)}\n|${"-|".repeat(60)}\n${`|${" cell text |".repeat(60)}\n`.repeat(5000)}`)
  fast("unclosed brackets and emphasis", `${"[".repeat(50_000)}\n${"*a".repeat(50_000)}\n${"`".repeat(50_000)}`)
  fast("many images", "![a](b.png) ".repeat(20_000))
  fast("many dollar signs that close no math", "$a ".repeat(33_000))
  fast("many dollar signs over many lines", "$a \n".repeat(50_000))
  fast("many display math openers", "$$a ".repeat(25_000))
  fast("a line of tabs in a code block", `${"\t".repeat(100_000)}x`, 20)
  fast("a long line of wide chars in a code block", `    ${"漢".repeat(99_000)}`, 20)
  fast("a document too long to show whole", "line\n\n".repeat(200_000))
  fast("an HTML block of tags that never close", `<div>\n${"<b x\n".repeat(30_000)}`)
  fast("an HTML block of quotes that never close", `<div>\n${"<a 'x\n".repeat(30_000)}`)
  fast("an HTML block of double quotes that never close", `<div>\n${'<b x="y\n'.repeat(30_000)}`)
  fast("an HTML tag with a long name that never closes", `<div>\n<${"a".repeat(99_000)}`)
  fast("inline tags that never close", `text ${"<b x='y <a \"z ".repeat(30_000)}`)
  // About 0.03 s here; searching each table's end from the start took 0.8 s.
  fast("many small tables", "|a\n|-\n\n".repeat(12_000), 80, 400)

  test("a huge HTML block shows its start and says the rest is cut", () => {
    const doc = render(`<div>\n${"<b>word</b>\n".repeat(40_000)}</div>`, 80)
    expect(rows(doc)[0]).toStartWith("word word")
    expect(rows(doc).at(-1)).toContain("…")
    expect(rows(doc).join(" ").split("word").length - 1).toBeLessThan(40_000)
  })

  test("a document past the row limit says it stops", () => {
    const doc = render("line\n\n".repeat(200_000), 80)
    expect(rows(doc).at(-1)).toContain("too long")
  })
})

describe("display language", () => {
  afterEach(() => setMessages("en", {}))

  test("the preview's own texts are translated; a wide note wraps inside the pane", () => {
    setMessages("ja", { "[image: {0}]": "[画像: {0}]", "… {0} more rows": "… ほかに {0} 行あります。表示できる行数の上限に達しました。" })
    expect(rows(render("![ロゴ](logo.png)", 40))).toEqual(["[画像: ロゴ] logo.png"])
    const body = "| 1 | 2 |\n".repeat(MAX_TABLE_ROWS + 50)
    const doc = render(`| a | b |\n|-|-|\n${body}`, 20)
    for (const row of rows(doc)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(20)
    expect(rows(doc).slice(-4).join(" ")).toContain("ほかに 50 行あります。")
  })
})
