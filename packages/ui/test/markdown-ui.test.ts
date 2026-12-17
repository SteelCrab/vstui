import { describe, expect, test } from "bun:test"
import { deflateSync } from "node:zlib"
import { MarkdownUi } from "../src/markdown-ui"
import type { RpcClient } from "../src/rpc"

/** A PNG of one gray color, `width` by `height` pixels. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(Bun.hash.crc32(body) >>> 0, 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bits per sample
  header[9] = 0 // gray
  const rows = Buffer.alloc((width + 1) * height, 0x80)
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0 // no filter
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** A Markdown UI on a fake server that counts what it is asked. */
function fake(files: Record<string, string | Buffer>, sizes: Record<string, number> = {}, refuse: (path: string, document: string) => boolean = () => false) {
  const calls: Record<string, number> = {}
  /** The images asked for, in order, and the most asked for at once. */
  const images: string[] = []
  const out = { now: 0, most: 0 }
  let queue = Promise.resolve()
  const rpc = {
    call: async (method: string, params: { path?: string; text?: string; language?: string; document?: string }) => {
      calls[method] = (calls[method] ?? 0) + 1
      if (method === "markdown/image") {
        images.push(params.path!)
        out.now++
        out.most = Math.max(out.most, out.now)
        // An image takes a while to come.
        await Bun.sleep(5)
        out.now--
      }
      // An answer comes later, as from a real server.
      await Bun.sleep(1)
      if (method === "markdown/image" && refuse(params.path!, params.document!)) throw new Error("outside the workspace")
      // No grammar for COBOL: no colors.
      if (method === "syntax/highlight" && params.language === "cobol") return { lines: [] }
      if (method === "syntax/highlight") return { lines: (params.text ?? "").split("\n").map(() => [{ start: 0, end: 1, style: "keyword" }]) }
      const file = files[params.path ?? ""]
      if (file === undefined) throw new Error(`${params.path}: not found`)
      if (method === "fs/stat") return { isFile: true, isDir: false, isSymlink: false, size: sizes[params.path!] ?? Buffer.from(file).length, mtime: 0, ctime: 0 }
      const data = Buffer.from(file).toString("base64")
      if (method === "fs/readFile" || method === "markdown/image") return { data }
      throw new Error(`unexpected ${method}`)
    },
  } as unknown as RpcClient
  const ui = new MarkdownUi({
    rpc,
    root: "/ws",
    run: (task) => {
      queue = queue.then(task)
    },
    settings: () => ({}),
    buffer: () => undefined,
    images: () => ({ enabled: true, cellAspect: 2 }),
  })
  const total = () => Object.values(calls).reduce((n, c) => n + c, 0)
  /** Waits until the fake server is asked nothing more for a while; fails
   * after 3 s of questions. */
  const settle = async () => {
    const deadline = Date.now() + 3000
    let before = -1
    while (before !== total()) {
      if (Date.now() > deadline) throw new Error(`still asking after 3 s: ${JSON.stringify(calls)}`)
      before = total()
      await Bun.sleep(30)
      await queue
    }
  }
  return { ui, calls, settle, images, out }
}

describe("MarkdownUi", () => {
  test("a document with many code blocks is highlighted once, not again and again", async () => {
    const doc = Array.from({ length: 400 }, (_, i) => `\`\`\`rust\nfn f${i}() {}\n\`\`\``).join("\n\n")
    const { ui, calls, settle } = await fake({ "/ws/a.md": doc })
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    await ui.load(p)
    await settle()
    const asked = calls["syntax/highlight"] ?? 0
    // The first blocks take the colors; the rest stay plain.
    expect(p.doc.lines[0]!.segments.some((s) => s.syntax === "keyword")).toBe(true)
    expect(asked).toBeGreaterThan(0)
    expect(asked).toBeLessThanOrEqual(400)
    await Bun.sleep(200)
    await settle()
    expect(calls["syntax/highlight"]).toBe(asked)
    ui.dispose()
  })

  test("blocks past those asked for at once are asked for later, also after answers without colors", async () => {
    const blocks = [...Array.from({ length: 40 }, (_, i) => `\`\`\`cobol\nx${i}\n\`\`\``), "```rust\nfn last() {}\n```"]
    const { ui, settle } = await fake({ "/ws/a.md": blocks.join("\n\n") })
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    await ui.load(p)
    await settle()
    const last = p.doc.lines.findLast((l) => l.segments.some((s) => s.text.includes("last")))!
    expect(last.segments.some((s) => s.syntax === "keyword")).toBe(true)
    ui.dispose()
  })

  test("a file too large to preview is not read; the preview says why", async () => {
    const { ui, calls } = await fake({ "/ws/big.md": "# Big" }, { "/ws/big.md": 64 * 1024 * 1024 })
    const p = ui.create("/ws/big.md", false)
    p.resize(40, 10)
    await ui.load(p)
    expect(calls["fs/readFile"]).toBeUndefined()
    expect(p.error).toBe("Could not read /ws/big.md: it is larger than 16 MB.")
    ui.dispose()
  })

  test("a text that comes after its preview closed asks for no images", async () => {
    const { ui, calls, settle } = await fake({ "/ws/a.md": "![i](i.png)\n", "/ws/i.png": png(8, 8) })
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    const loading = ui.load(p)
    ui.close(p)
    await loading
    await settle()
    expect(calls["fs/readFile"]).toBe(1)
    expect(calls["markdown/image"]).toBeUndefined()
  })

  test("an image answer that comes after the previews closed is not kept", async () => {
    let refused = true
    const { ui, calls, settle } = await fake({ "/ws/a.md": "![i](i.png)\n", "/ws/i.png": png(8, 8) }, {}, () => refused)
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    await ui.load(p)
    // The image is asked for; the preview closes before the answer.
    expect(calls["markdown/image"]).toBe(1)
    ui.close(p)
    await settle()
    refused = false
    const q = ui.create("/ws/a.md", false)
    q.resize(40, 10)
    await ui.load(q)
    await settle()
    expect(calls["markdown/image"]).toBe(2)
    expect(q.sources.image?.("i.png")).toBeDefined()
    ui.dispose()
  })

  test("an image refused for one document is asked for again for another", async () => {
    const files = { "/ws/a.md": "![i](i.png)\n", "/ws/b/c.md": "![i](../i.png)\n", "/ws/i.png": png(8, 8) }
    const { ui, calls, settle } = await fake(files, {}, (_, document) => document === "/ws/a.md")
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    await ui.load(p)
    await settle()
    expect(p.sources.image?.("i.png")).toBeUndefined()
    const q = ui.create("/ws/b/c.md", false)
    q.resize(40, 10)
    await ui.load(q)
    await settle()
    expect(calls["markdown/image"]).toBe(2)
    expect(q.sources.image?.("../i.png")).toBeDefined()
    ui.dispose()
  })

  test("images are read two at a time, those nearest the view first", async () => {
    // Image k is on line 42 k, with 20 paragraphs after it.
    const names = Array.from({ length: 10 }, (_, i) => `i${i}.png`)
    const files: Record<string, string | Buffer> = { "/ws/a.md": names.map((n) => `![${n}](${n})\n\n${"text\n\n".repeat(20)}`).join("") }
    for (const n of names) files[`/ws/${n}`] = png(8, 8)
    const { ui, settle, images, out } = await fake(files)
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    p.pendingLine = 42 * 7
    await ui.load(p)
    await settle()
    expect(out.most).toBeLessThanOrEqual(2)
    expect(images[0]).toBe("/ws/i7.png")
    expect([...images].sort()).toEqual(names.map((n) => `/ws/${n}`))
    ui.dispose()
  })

  test("a large local image is decoded to fit a 1024 pixel box", async () => {
    const { ui, settle } = await fake({ "/ws/a.md": "![tall](tall.png)\n", "/ws/tall.png": png(600, 3000) })
    const p = ui.create("/ws/a.md", false)
    p.resize(40, 10)
    await ui.load(p)
    await settle()
    const image = p.sources.image?.("tall.png")
    expect(image).toBeDefined()
    expect(Math.max(image!.width, image!.height)).toBeLessThanOrEqual(1024)
    expect(image!.height).toBeGreaterThan(image!.width)
    // Laid out by its own size, in rows of its own.
    expect(p.doc.images).toHaveLength(1)
    ui.dispose()
  })
})
