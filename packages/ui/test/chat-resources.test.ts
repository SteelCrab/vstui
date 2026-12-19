import { expect, test } from "bun:test"
import { AgentsModel, browserStatus } from "../src/agents-view"
import { chatFile, THUMBNAIL_ROWS } from "../src/chat-resources"

function rows(text: string, images = true) {
  const chat = new AgentsModel()
  chat.entries.push({ kind: "agent", text })
  return chat.lines(58, 0, true, { workspace: true, showAgentName: false, showContext: false, preview: () => images })
}

test("chat links use terminal cells and preserve line numbers and escaped spaces", () => {
  const row = rows("참고 [문서](docs/get%20started.md#L12) 및 `main.ts:3`")[0]!
  expect(row.files).toEqual([
    { start: 5, cells: 4, file: { path: "docs/get started.md", line: 12 } },
    { start: 13, cells: 9, file: { path: "main.ts", line: 3 } },
  ])
  expect(chatFile("file:///home/dev/image.png")).toEqual({ path: "/home/dev/image.png" })
  for (const url of ["../secret", "file://evil/x", "https://example.org/a.svg", "javascript:foo", "//host/a", "%2e%2e/x", "a%00b"]) {
    expect(chatFile(url, true)).toBeUndefined()
  }
})

test("wrapped links retain the complete URL and the first file line on every row", () => {
  const url = "https://example.org/" + "chapter/".repeat(8) + "index?x=1#summary"
  const path = "src/" + "module/".repeat(10) + "index.ts"
  for (const [text, file] of [
    [url, { path: url, external: true }],
    ["`" + url + "`", { path: url, external: true }],
    [path + ":42:5", { path, line: 42 }],
    ["`" + path + "#L35-L42`", { path, line: 35 }],
    ["[" + "한글".repeat(18) + "](./src/test.ts:18:2)", { path: "./src/test.ts", line: 18 }],
  ] as const) {
    const list = rows(text)
    expect(list.length).toBeGreaterThan(1)
    for (const row of list) {
      expect(row.files).toEqual([{ start: 0, cells: Bun.stringWidth(row.text), file }])
    }
  }
})

test("raw user URLs use displayed cells after soft and hard breaks", () => {
  const chat = new AgentsModel()
  const url = "https://example.org/" + "index/".repeat(4)
  chat.entries.push({ kind: "user", text: "설명 " + url + "\n문서 https://example.org/b.", context: null })
  const list = chat.lines(30, 0, true, { workspace: true, showAgentName: false, showContext: false })
  expect(list[0]?.files).toBeUndefined()
  expect(list[1]?.files).toEqual([{ start: 0, cells: 30, file: { path: url, external: true } }])
  expect(list[2]?.files).toEqual([{ start: 0, cells: url.length - 30, file: { path: url, external: true } }])
  expect(list[3]?.files).toEqual([{ start: 5, cells: 21, file: { path: "https://example.org/b", external: true } }])
})

test("chat links allow web and mail but refuse commands, malformed URLs and directory escapes", () => {
  expect(rows("[연락](mailto:help@example.org)")[0]?.files?.[0]?.file).toEqual({ path: "mailto:help@example.org", external: true })
  expect(rows("HTTP://example.org/raw")[0]?.files?.[0]?.file).toEqual({ path: "HTTP://example.org/raw", external: true })
  for (const text of ["[bad](command:workbench.action.quit)", "`https://example.org:bad`", "`../private.ts`", "[bad](%2e%2e/passwords.txt)"]) {
    expect(rows(text).some(row => row.files)).toBe(false)
  }
})

test("browser completion directives are readable, including when split across streamed events", () => {
  const chat = new AgentsModel()
  chat.begin(2, "look up", null, 0)
  const status = '::browser-complete{title="날씨 확인 완료"}'
  chat.apply(2, { type: "text", text: status.slice(0, 10) })
  chat.apply(2, { type: "text", text: status.slice(10) + "\n\n[weather](https://example.org)" })
  const answer = chat.entries.at(-1)
  expect(answer).toEqual({ kind: "agent", text: "✓ 날씨 확인 완료\n\n[weather](https://example.org)" })
  const example = "```\n" + status + "\n```"
  expect(browserStatus(example)).toBe(example)
  expect(browserStatus('::browser-complete{title="a\\u001bb"}')).toBe("✓ ab")
  expect(rows("[weather](https://example.org)")[0]?.files?.[0]?.file).toEqual({ path: "https://example.org", external: true })
  expect(rows("[bad](javascript:alert)")[0]?.files).toBeUndefined()
})

test("tool images are bounded per live chat and unavailable on text terminals", () => {
  const chat = new AgentsModel()
  chat.begin(1, "capture", null, 0)
  const data = Buffer.from("sample").toString("base64")
  for (let i = 0; i < 6; i++) chat.apply(1, { type: "image", data, mimeType: "image/png" })
  chat.apply(1, { type: "image", data, mimeType: "text/plain" })
  expect(chat.entries.filter(e => e.kind === "image")).toHaveLength(4)
  expect(chat.lines(60, 0).filter(row => row.text === "Image preview unavailable.")).toHaveLength(4)
  const list = chat.lines(60, 0, true, { showAgentName: false, showContext: false, workspace: true, preview: () => true })
  expect(list.filter(line => line.thumbnail)).toHaveLength(4 * THUMBNAIL_ROWS)
})

test("local and public HTTPS Markdown pictures are deduplicated and depend on preview support", () => {
  const reply = "![로고](logo.svg)\n\n`logo.svg`\n\n![external](https://example.org/banner.jpg)"
  const list = rows(reply)
  const images = list.filter(line => line.thumbnail)
  expect(images).toHaveLength(2 * THUMBNAIL_ROWS)
  expect(images[0]?.thumbnail).toEqual({ offset: 0, source: { path: "logo.svg" } })
  expect(images[THUMBNAIL_ROWS]?.thumbnail).toEqual({ offset: 0, source: { url: "https://example.org/banner.jpg" } })
  expect(list.find(line => line.text.includes("로고"))?.files?.[0]?.file.path).toBe("logo.svg")
  expect(rows(reply, false).some(line => line.thumbnail)).toBe(false)
})

test("every wrapped part of an external picture links to its own source even without graphics", () => {
  const url = "https://upload.wikimedia.org/wikipedia/commons/a/af/Tux.png"
  const text = "![리눅스 마스코트 턱스](" + url + ")\n\n![icon](badge.svg)"
  const list = rows(text, false).filter(row => row.text)
  expect(list.length).toBeGreaterThan(2)
  for (const row of list.slice(0, -1)) expect(row.files?.[0]?.file).toEqual({ path: url, external: true })
  expect(list.at(-1)?.files?.[0]?.file).toEqual({ path: "badge.svg" })
  for (const example of [url, "[text](" + url + ")", "![no](http://example.org/a.png)", "![no](https://localhost/secret)"]) {
    expect(rows(example).some(row => row.thumbnail)).toBe(false)
  }
})

test("raw SVG and fenced SVG both preview after the source, preserving selectable text", () => {
  const svg = '<svg width="20" height="20"><circle r="8"/></svg>'
  for (const reply of [svg, "```svg\n" + svg + "\n```"]) {
    const list = rows(reply)
    expect(list.some(line => line.entry?.kind === "agent" && line.entry.text === reply)).toBe(true)
    const first = list.find(line => line.thumbnail)
    expect(first?.thumbnail?.source).toEqual({ svg })
    expect(first?.entry).toBeUndefined()
  }
})
