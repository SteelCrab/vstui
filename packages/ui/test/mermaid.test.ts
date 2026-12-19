import { NativeImage } from "@opentui/core"
import { expect, test } from "bun:test"
import { AgentsModel } from "../src/agents-view"
import { THUMBNAIL_ROWS } from "../src/chat-resources"
import { diagramSource, mermaidPicture, mermaidRows } from "../src/mermaid"

test("local Mermaid pictures contain diagram pixels and have bounded size", async () => {
  for (const code of [
    "flowchart LR\n A[시작] --> B[끝]",
    "sequenceDiagram\n A->>B: Hello",
    "stateDiagram-v2\n [*] --> Open\n Open --> Closed",
    "classDiagram\n Vehicle <|-- Car",
    "erDiagram\n MEMBER ||--o{ ORDER : places",
  ]) {
    const picture = await mermaidPicture(code)
    expect(picture?.extension).toBe(".png")
    const image = NativeImage.decode(picture!.bytes)
    try {
      expect(image.width).toBeLessThanOrEqual(1600)
      expect(image.height).toBeLessThanOrEqual(1200)
      const pixels = image.raw("rgba8").data
      expect(pixels.some((value, i) => i % 4 === 0 && value !== pixels[0])).toBe(true)
    } finally {
      image.dispose()
    }
  }
})

test("compact edges and semicolon separators keep nodes, labels and Korean cell widths", async () => {
  const compact = "graph LR;A-->B;B-->|검토|C;"
  const standard = "graph LR\n A --> B\n B -->|검토| C"
  const result = await mermaidPicture(compact)
  expect(result).toBeDefined()
  expect(result?.bytes).toEqual((await mermaidPicture(standard))?.bytes)
  const rows = mermaidRows("flowchart LR\nA[시작]-->B[작업 완료]", 50)!
  expect(rows[1]).toContain("작업 완료")
  expect(new Set(rows.map(line => Bun.stringWidth(line))).size).toBe(1)
  expect(mermaidRows("graph LR\nA[Before;after]-->B", 50)?.join("\n")).toContain("Before;after")
  expect(mermaidRows(compact, 6)).toBeUndefined()
})

test("invalid, interactive, oversized and unsupported diagrams remain source", async () => {
  for (const code of [
    "graph LR\n ???",
    "graph TD\n A -->",
    "graph TD\n A --> B\n click A \"https://example.org\"",
    "graph TD\n A --> B\n style A fill:url(https://example.org)",
    "flowchart LR\n %%{init: {}}%%\n A --> B",
    "pie\n \"a\" : 4",
    "graph TD\n" + "X --> Y\n".repeat(120),
    "graph TD\n" + "X & ".repeat(34) + "Y --> Z",
  ]) expect(await mermaidPicture(code)).toBeUndefined()
  expect(diagramSource("graph TD\n A --> B")).toBe(true)
})

test("chat replaces only a closed Mermaid fence and restores the source if graphics fail", () => {
  const chat = new AgentsModel()
  const code = "graph LR\n A --> B\n"
  const message = { kind: "agent" as const, text: "Before\n\n```mermaid\n" + code }
  chat.entries.push(message)
  const rows = (images: boolean) => chat.lines(45, 0, true,
    { workspace: true, showAgentName: false, showContext: false, preview: () => images })
  expect(rows(true).some(l => l.thumbnail)).toBe(false)
  message.text += "```\n\nAfter"
  const shown = rows(true)
  const graph = shown.filter(l => l.thumbnail)
  expect(graph).toHaveLength(THUMBNAIL_ROWS)
  expect(graph[0]?.thumbnail?.source).toEqual({ mermaid: code })
  expect(graph[0]?.entry).toBe(message)
  expect(shown.filter(l => l.text).map(l => l.text)).toEqual(["Before", "After"])
  expect(rows(false).some(l => l.text.includes("A --> B"))).toBe(true)
  const plain = chat.lines(45, 0, true, { workspace: true, showAgentName: false, showContext: false })
  expect(plain.some(l => l.text.includes("►"))).toBe(true)
  expect(plain.find(l => l.text.includes("►"))?.entry).toBe(message)
  expect(rows(true).some(l => l.thumbnail)).toBe(true)
})
