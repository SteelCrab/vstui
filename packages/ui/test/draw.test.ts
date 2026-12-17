// Cutting and wrapping text by cells, also wide (CJK) and combined chars.

import { expect, test } from "bun:test"
import { fit, width, wrap } from "../src/draw"

test("fit cuts at a char boundary with an ellipsis, never inside a wide char", () => {
  expect(fit("Explorer", 20)).toBe("Explorer")
  expect(fit("Explorer", 5)).toBe("Expl…")
  expect(fit("탐색기 보기", 5)).toBe("탐색…")
  expect(width(fit("탐색기 보기", 5))).toBe(5)
  // Four cells: "탐" (2) and the ellipsis (1); "색" would not fit.
  expect(fit("탐색기", 4)).toBe("탐…")
  expect(width(fit("エクスプローラー", 7))).toBeLessThanOrEqual(7)
  expect(fit("abc", 0)).toBe("")
  expect(fit("탐색기", 1)).toBe("…")
})

test("fit keeps a char and its combining marks together", () => {
  const decomposed = "éééé"
  const cut = fit(decomposed, 3)
  expect(cut).toBe("éé…")
  // A family emoji is one grapheme.
  expect(fit("👨‍👩‍👧 family", 4)).toBe("👨‍👩‍👧 …")
})

test("wrap breaks at spaces, and between wide chars of text without spaces", () => {
  expect(wrap("one two three", 7)).toEqual(["one two", "three"])
  const lines = wrap("設定ファイルにエラーがあります。", 10)
  expect(lines.length).toBeGreaterThan(1)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(10)
  expect(lines.join("")).toBe("設定ファイルにエラーがあります。")
  expect(wrap("탭 문자가 차지하는 열 수", 8).every((l) => width(l) <= 8)).toBe(true)
  expect(wrap("ééé", 2)).toEqual(["éé", "é"])
})

test("wrap breaks Japanese between chars but keeps an English word whole", () => {
  const lines = wrap("タブ文字が占める列数と、Tab キーで挿入されるスペースの数です。", 24)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(24)
  expect(lines.some((l) => l.includes("Tab"))).toBe(true)
  expect(lines.join("").replace(/ /g, "")).toBe("タブ文字が占める列数と、Tabキーで挿入されるスペースの数です。")
  // A line does not start with a closing mark such as 、 or 。.
  const marks = wrap("あいうえおかきくけこ、さしすせそ。", 10)
  for (const line of marks) expect(line.startsWith("、") || line.startsWith("。"), line).toBe(false)
  // Korean keeps its spaces and breaks at them.
  expect(wrap("탭 문자가 차지하는 열 수", 10)).toEqual(["탭 문자가", "차지하는", "열 수"])
})

test("wrap keeps paragraphs: a line break starts a line, an empty line stays", () => {
  expect(wrap("First paragraph.\n\nSecond paragraph.", 80)).toEqual(["First paragraph.", "", "Second paragraph."])
  expect(wrap("one two\nthree", 5)).toEqual(["one", "two", "three"])
  // A tab is white space; a line break at the end adds no line.
  expect(wrap("Name:\tMina\n", 80)).toEqual(["Name: Mina"])
})

test("wrap keeps the spaces around brackets as they are", () => {
  expect(wrap("Call f( x, y )", 80)).toEqual(["Call f( x, y )"])
  expect(wrap('{ "a": 1 }', 80)).toEqual(['{ "a": 1 }'])
  expect(wrap("a ( is not closed", 80)).toEqual(["a ( is not closed"])
  expect(wrap("日本語「 テスト 」です", 80)).toEqual(["日本語「 テスト 」です"])
  expect(wrap("see (the notes) here", 80)).toEqual(["see (the notes) here"])
  // A cut word does not start a line with a closing mark either.
  expect(wrap("(bar)", 4)).toEqual(["(ba", "r)"])
})

test("wrap with no room gives a char per line and never throws", () => {
  expect(wrap("ab", -1)).toEqual(["a", "b"])
  expect(wrap("ab", 0)).toEqual(["a", "b"])
  expect(wrap("", 5)).toEqual([])
})
