import { describe, expect, test } from "bun:test"
import { linkAt, markdownDefinition, markdownFoldingRanges, markdownSymbols, readMarkdownText } from "../src/markdown-language"
import type { RpcClient } from "../src/rpc"

describe("linkAt", () => {
  const line = "See [the setup](docs/guide.md#setup \"Guide\") and ![logo](<img/a b.png>) or [ref][Docs] and [Docs]."

  test("an inline link or image anywhere from its text to its closing parenthesis", () => {
    for (const at of [line.indexOf("[the"), line.indexOf("setup]"), line.indexOf("guide.md"), line.indexOf(") and")]) {
      expect(linkAt(line, at)).toEqual({ kind: "target", target: "docs/guide.md#setup" })
    }
    expect(linkAt(line, line.indexOf("logo"))).toEqual({ kind: "target", target: "img/a b.png" })
    expect(linkAt(line, 0)).toBeNull()
    expect(linkAt(line, line.indexOf(" and !"))).toBeNull()
  })

  test("a reference link names its definition; full, collapsed and shortcut forms", () => {
    expect(linkAt(line, line.indexOf("ref]"))).toEqual({ kind: "reference", label: "docs" })
    expect(linkAt(line, line.lastIndexOf("Docs"))).toEqual({ kind: "reference", label: "docs" })
    expect(linkAt("[Docs][] x", 2)).toEqual({ kind: "reference", label: "docs" })
  })

  test("a long line is searched near the cursor only, so it costs no more than a short one", () => {
    const start = performance.now()
    expect(linkAt("[a](".repeat(40_000), 80_000)).toEqual({ kind: "reference", label: "a" })
    expect(linkAt("[".repeat(100_000), 50_000)).toBeNull()
    expect(linkAt(`${"x ".repeat(50_000)}[b](b.md)`, 100_002)).toEqual({ kind: "target", target: "b.md" })
    // About 0.01 s here; the whole line took 5 s.
    expect(performance.now() - start).toBeLessThan(500)
  })

  test("a reference definition's target", () => {
    expect(linkAt("[docs]: ./docs/guide.md 'Title'", 10)).toEqual({ kind: "target", target: "./docs/guide.md" })
    expect(linkAt("   [docs]: <a b.md>", 4)).toEqual({ kind: "target", target: "a b.md" })
  })
})

describe("markdownDefinition", () => {
  const root = "/ws"
  const files: Record<string, string> = {
    "/ws/docs/guide.md": "# Guide\n\nText.\n\n## Set up: the tools\n",
    "/ws/src/main.rs": "fn main() {}\n",
  }
  const read = async (path: string) => files[path] ?? null
  const doc = "# Top\n\nSee [guide](docs/guide.md#set-up-the-tools), [code](src/main.rs#L1), [top](#top), [x][docs], [gone](no.md), [web](https://example.com).\n\n[docs]: docs/guide.md\n"
  const at = (text: string) => ({ line: 2, character: doc.split("\n")[2]!.indexOf(text) })

  test("a link to a heading of another file goes to the heading", async () => {
    expect(await markdownDefinition(doc, at("guide]"), "/ws/README.md", root, read)).toMatchObject({ path: "/ws/docs/guide.md", line: 4 })
  })

  test("a line fragment, a heading of the same file, and a reference's definition", async () => {
    expect(await markdownDefinition(doc, at("code]"), "/ws/README.md", root, read)).toMatchObject({ path: "/ws/src/main.rs", line: 0 })
    expect(await markdownDefinition(doc, at("top]"), "/ws/README.md", root, read)).toMatchObject({ path: "/ws/README.md", line: 0 })
    expect(await markdownDefinition(doc, at("x]"), "/ws/README.md", root, read)).toMatchObject({ path: "/ws/README.md", line: 4 })
  })

  test("a missing file, a web link and plain text have no definition", async () => {
    expect(await markdownDefinition(doc, at("gone]"), "/ws/README.md", root, read)).toBeNull()
    expect(await markdownDefinition(doc, at("web]"), "/ws/README.md", root, read)).toBeNull()
    expect(await markdownDefinition(doc, { line: 2, character: 0 }, "/ws/README.md", root, read)).toBeNull()
  })
})

describe("markdownSymbols", () => {
  test("the headings, nested by level; each selects the heading's text on its line", () => {
    const text = "# Title\n\nUsage\n-----\n\n  ### `run` it ✔️ ###\n\n## Next\n"
    expect(markdownSymbols(text)).toEqual([
      { name: "# Title", kind: 15, depth: 0, line: 0, start: 0, end: 7, startLine: 0, endLine: 8 },
      { name: "## Usage", kind: 15, depth: 1, line: 2, start: 0, end: 5, startLine: 2, endLine: 6 },
      { name: "### run it ✔️", kind: 15, depth: 2, line: 5, start: 2, end: [..."  ### `run` it ✔️ ###"].length, startLine: 5, endLine: 6 },
      { name: "## Next", kind: 15, depth: 1, line: 7, start: 0, end: 7, startLine: 7, endLine: 8 },
    ])
  })
})

describe("markdownFoldingRanges", () => {
  test("regions, heading sections and blocks of more than one line, without a blank last line", () => {
    const text = "# A\n\n- one\n  more\n- two\n\n```\ncode\n```\n<!-- #region x -->\ntext\n<!-- #endregion -->\n\n## B\nb\n"
    expect(markdownFoldingRanges(text)).toEqual([
      { startLine: 9, endLine: 11, kind: "region" },
      { startLine: 0, endLine: 14 },
      { startLine: 13, endLine: 14 },
      { startLine: 2, endLine: 3 },
      { startLine: 6, endLine: 8 },
    ])
  })

  test("a comment of several lines folds as a comment; an unmatched end marker is no range", () => {
    expect(markdownFoldingRanges("<!--\na\nb\n-->\n\n<!-- #endregion -->\n")).toEqual([{ startLine: 0, endLine: 3, kind: "comment" }])
  })
})

describe("readMarkdownText", () => {
  /** A fake server with one file of `size` bytes; it counts the reads. */
  function server(size: number) {
    const reads: string[] = []
    const rpc = {
      call: async (method: string, params: { path?: string; bufferId?: number }) => {
        reads.push(method)
        if (method === "buffer/text") return { text: "# Open", version: 1, selections: [] }
        if (params.path !== "/ws/a.md") throw new Error("not found")
        if (method === "fs/stat") return { isFile: true, isDir: false, isSymlink: false, size, mtime: 0, ctime: 0 }
        if (method === "fs/readFile") return { data: Buffer.from("# A").toString("base64") }
        throw new Error(`unexpected ${method}`)
      },
    } as unknown as RpcClient
    return { rpc, reads }
  }

  test("an open buffer's text, else the file's; none for a missing file", async () => {
    const { rpc } = server(3)
    expect(await readMarkdownText(rpc, "/ws/a.md", 4)).toBe("# Open")
    expect(await readMarkdownText(rpc, "/ws/a.md")).toBe("# A")
    expect(await readMarkdownText(rpc, "/ws/gone.md")).toBeNull()
  })

  test("a file larger than 16 MB is not read", async () => {
    const { rpc, reads } = server(64 * 1024 * 1024)
    expect(await readMarkdownText(rpc, "/ws/a.md")).toBe("")
    expect(reads).not.toContain("fs/readFile")
  })
})
