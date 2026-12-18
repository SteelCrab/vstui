import { describe, expect, test } from "bun:test"
import type { SymbolItem } from "@vstui/protocol"
import { breadcrumbSegments, layoutBreadcrumbs, segmentText, SEPARATOR } from "../src/breadcrumbs"
import { width } from "../src/draw"
import { symbolPath, symbolTree } from "../src/symbols"

const sym = (name: string, depth: number, startLine: number, endLine: number, kind = 12): SymbolItem => ({
  name,
  kind,
  depth,
  line: startLine,
  start: 0,
  end: name.length,
  startLine,
  endLine,
})

/** The bar's text as drawn: the placed segments with separators, after
 * "… › " and before " › …" when cut there. */
function drawn(texts: string[], cells: number, active = -1): string {
  const { lead, trail, placed } = layoutBreadcrumbs(texts, cells, active)
  return (lead ? `…${SEPARATOR}` : "") + placed.map((p) => p.text).join(SEPARATOR) + (trail ? `${SEPARATOR}…` : "")
}

describe("breadcrumbSegments", () => {
  const tree = symbolTree([sym("Server", 0, 0, 20, 5), sym("run", 1, 2, 9, 6), sym("main", 0, 22, 30)])

  test("folders from the workspace, the file, then the symbols that hold the cursor", () => {
    const segments = breadcrumbSegments("/ws", "/ws/src/main.rs", symbolPath(tree, 4), "on", "on")
    expect(segments.map((s) => [s.kind, s.label])).toEqual([
      ["folder", "src"],
      ["file", "main.rs"],
      ["symbol", "Server"],
      ["symbol", "run"],
    ])
    expect(segments[0]).toMatchObject({ path: "/ws/src" })
    expect(segments[1]).toMatchObject({ path: "/ws/src/main.rs" })
  })

  test("\"last\" keeps the last of each part, \"off\" none; a file outside the workspace shows its whole path", () => {
    const path = symbolPath(tree, 4)
    expect(breadcrumbSegments("/ws", "/ws/src/main.rs", path, "last", "last").map((s) => s.label)).toEqual(["main.rs", "run"])
    expect(breadcrumbSegments("/ws", "/ws/src/main.rs", path, "off", "on").map((s) => s.label)).toEqual(["Server", "run"])
    expect(breadcrumbSegments("/ws", "/tmp/x/a.rs", [], "on", "off").map((s) => s.label)).toEqual(["tmp", "x", "a.rs"])
  })

  test("a name with control characters is drawn without them", () => {
    expect(breadcrumbSegments("/ws", "/ws/a\u001b[2Jb.rs", [], "on", "on")[0]!.label).toBe("a [2Jb.rs")
  })

  test("a symbol shows its kind's icon before its name", () => {
    const [segment] = breadcrumbSegments("/ws", "/ws/a.rs", symbolPath(tree, 25), "off", "on")
    expect(segmentText(segment!, false)).toBe("ƒ main")
  })
})

describe("layoutBreadcrumbs", () => {
  test("segments that fit are drawn whole", () => {
    expect(drawn(["src", "main.rs", "ƒ main"], 80)).toBe("src › main.rs › ƒ main")
  })

  test("at 80 columns the first segments give way to … and the last ones stay, wide names included", () => {
    const texts = ["프로젝트", "소스코드", "모듈", "サーバー", "設定ファイル", "구성요소.rs", "ƒ 初期化する関数"]
    const total = texts.reduce((sum, s) => sum + width(s), 0) + width(SEPARATOR) * (texts.length - 1)
    expect(total).toBeGreaterThan(60)
    const out = drawn(texts, 40)
    expect(width(out)).toBeLessThanOrEqual(40)
    expect(out.startsWith(`…${SEPARATOR}`)).toBe(true)
    expect(out.endsWith("구성요소.rs › ƒ 初期化する関数")).toBe(true)
    const long = [...Array.from({ length: 12 }, (_, i) => `폴더${i}`), "파일.ts", "ƒ 함수"]
    const at80 = drawn(long, 78)
    expect(width(at80)).toBeLessThanOrEqual(78)
    expect(at80.endsWith("파일.ts › ƒ 함수")).toBe(true)
    expect(at80).toContain("…")
  })

  test("the segment with the keyboard focus is always placed: the bar is laid out around it", () => {
    const texts = ["프로젝트", "소스코드", "모듈", "サーバー", "設定ファイル", "구성요소.rs", "ƒ 初期化する関数"]
    const first = layoutBreadcrumbs(texts, 40, 0)
    expect(first.placed[0]).toMatchObject({ index: 0, text: "프로젝트", start: 0 })
    expect(first.lead).toBe(false)
    expect(first.trail).toBe(true)
    const out = drawn(texts, 40, 0)
    expect(width(out)).toBeLessThanOrEqual(40)
    expect(out.startsWith("프로젝트 › 소스코드")).toBe(true)
    expect(out.endsWith(`${SEPARATOR}…`)).toBe(true)
    // A segment in the middle: cut on both sides, and it is there.
    const middle = layoutBreadcrumbs(texts, 30, 3)
    expect(middle.placed.some((p) => p.index === 3 && p.text === "サーバー")).toBe(true)
    expect(width(drawn(texts, 30, 3))).toBeLessThanOrEqual(30)
    // A focused segment the default layout shows changes nothing.
    expect(layoutBreadcrumbs(texts, 40, 6)).toEqual(layoutBreadcrumbs(texts, 40))
    // Each placed segment's cells are where the drawn text has it.
    for (const p of first.placed) expect(width(out.slice(0, out.indexOf(p.text)))).toBe(p.start)
  })

  test("a last segment wider than the bar is cut from the left; a wide char is never cut in half", () => {
    const out = drawn(["src", "가나다라마바사아자차카타파하.rs"], 10)
    expect(width(out)).toBeLessThanOrEqual(10)
    expect(out.startsWith("…")).toBe(true)
    expect(out.endsWith(".rs")).toBe(true)
    expect(out).not.toContain("�")
  })

  test("each placed segment knows its cells, for clicks", () => {
    const { placed } = layoutBreadcrumbs(["ab", "한글"], 20)
    expect(placed).toEqual([
      { index: 0, text: "ab", start: 0, end: 2 },
      { index: 1, text: "한글", start: 5, end: 9 },
    ])
  })
})
