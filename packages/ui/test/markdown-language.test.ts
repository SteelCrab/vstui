import { describe, expect, test } from "bun:test"
import { linkAt, markdownDefinition } from "../src/markdown-language"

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
