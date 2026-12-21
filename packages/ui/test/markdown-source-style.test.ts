import { expect, test } from "bun:test"
import { MAX_STYLED_CHARS, markdownSourceSpans, type SourceSpan } from "../src/markdown-source-style"

/** Each span as `line:text=style`, read back from the source by its cells. */
function styled(text: string): string[] {
  const lines = text.split("\n")
  return markdownSourceSpans(text).map((s: SourceSpan) => `${s.line}:${lines[s.line]!.slice(s.start, s.end)}=${s.style}`)
}

test("headings, list markers, task boxes and finished tasks", () => {
  expect(styled("# Title\n\n- [x] done\n- [ ] open\n1. step")).toEqual([
    "0:#=marker", "0: Title=heading",
    "2:-=marker", "2:[x]=marker", "2:done=done",
    "3:-=marker", "3:[ ]=marker",
    "4:1.=marker",
  ])
})

test("fences color their lines as code until the matching fence, rules and quotes", () => {
  expect(styled("```ts\nlet `x` = 1\n~~~\n```\n---\n> **Note:** keep")).toEqual([
    "0:```ts=fence", "1:let `x` = 1=code", "2:~~~=code", "3:```=fence", "4:---=rule",
    "5:> =marker", "5:**Note:**=strong",
  ])
})

test("inline code wins over emphasis and links inside it; links show label and target", () => {
  expect(styled("Run `a *b* [c](d)` then [docs](guide.md \"Guide\") and <https://x.dev> *now*")).toEqual([
    "0:`a *b* [c](d)`=code",
    "0:[docs]=link", "0:(guide.md \"Guide\")=url", "0:<https://x.dev>=url",
    "0:*now*=emphasis",
  ])
  expect(styled("snake_case_name and 2*3*4")).toEqual([])
})

test("columns are display cells: wide characters and tabs move later spans", () => {
  const [code] = markdownSourceSpans("한글 `x`")
  expect(code).toEqual({ line: 0, start: 5, end: 8, style: "code" })
  const [tab] = markdownSourceSpans("\t`y`", 4)
  expect(tab).toEqual({ line: 0, start: 4, end: 7, style: "code" })
})

test("very long drafts are not styled", () => {
  expect(markdownSourceSpans("# a\n" + "x".repeat(MAX_STYLED_CHARS))).toEqual([])
})
