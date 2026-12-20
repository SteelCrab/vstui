import { createCanvas } from "@napi-rs/canvas"
import { expect, test } from "bun:test"
import { clipboardPng, isArtworkPath, loadChatArtwork, previewImage } from "../src/chat-artwork"
import type { RpcClient } from "../src/rpc"

const red = '<svg width="40" height="20"><rect width="100%" height="100%" fill="#ff0000"/></svg>'
const twoFrames = Buffer.from("47494638396101000100800000ff00000000ff2c00000000010001000002024401002c00000000010001000002024c01003b", "hex")

function remote(file: Buffer, symlink?: string, size = file.length) {
  const calls: string[] = []
  const rpc = { call: async (method: string, { path, document }: { path: string; document?: string }) => {
    calls.push(method + " " + path)
    if (method === "fs/stat") {
      const isDir = path === "/workspace/art"
      return { isFile: !isDir, isDir, isSymlink: path === symlink, size }
    }
    if (method === "markdown/image" && document !== "/workspace/.vstui-chat.md") throw new Error("outside workspace")
    if (method === "fs/readFile" || method === "markdown/image") return { data: file.toString("base64") }
    throw new Error("unexpected method")
  } } as unknown as RpcClient
  return { rpc, calls }
}

test("static inline SVG paints the expected color without reading any file", async () => {
  const { rpc, calls } = remote(Buffer.alloc(0))
  const svg = '<?xml version="1.0" encoding="UTF-8"?>\n<!--test-->\n' + red
  const image = (await loadChatArtwork(rpc, "/workspace", { svg }))?.image
  try {
    expect(calls).toEqual([])
    expect(image?.width).toBe(40)
    expect(image?.height).toBe(20)
    expect(Array.from(image!.raw("rgba8").data.subarray(0, 4))).toEqual([255, 0, 0, 255])
  } finally {
    image?.dispose()
  }
})

test("viewBox-only icons retain their proportions, transparency and local gradient paint", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 8">' +
    '<defs><linearGradient id="ink"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>' +
    '<g opacity="0.5"><path d="M0 0H16V8H0Z" fill="url(#ink)"/></g></svg>')
  const image = await previewImage(svg, ".SVG")
  try {
    expect(image!.width).toBe(2 * image!.height)
    expect(image!.width).toBeGreaterThan(16)
    const pixels = image!.raw("rgba8").data
    expect(pixels[0]).toBeGreaterThan(240)
    expect(pixels[3]).toBeCloseTo(128, -1)
    expect(pixels.at(-2)).toBeGreaterThan(240)
  } finally {
    image?.dispose()
  }
})

test("static SVG admits self-contained PNGs with a total pixel and count limit", async () => {
  const canvas = createCanvas(16, 10)
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = "red"
  ctx.fillRect(0, 0, 16, 10)
  const png = canvas.encodeSync("png").toString("base64")
  const element = (data: string) => '<image width="16" height="10" href="data:image/png;base64,' + data + '"/>'
  const render = (content: string) => previewImage(Buffer.from('<svg width="16" height="10" xml:space="preserve">' + content + '</svg>'), ".svg")
  const image = await render(element(png))
  try {
    expect(image?.width).toBe(16)
    expect(Array.from(image!.raw("rgba8").data.subarray(0, 4))).toEqual([255, 0, 0, 255])
  } finally {
    image?.dispose()
  }
  expect(await render(element(Buffer.from(red).toString("base64")))).toBeUndefined()
  expect(await render(element(png + "#"))).toBeUndefined()
  expect(await render(element(png).repeat(33))).toBeUndefined()
  const large = createCanvas(512, 512).encodeSync("png").toString("base64")
  expect(await render(element(large).repeat(17))).toBeUndefined()
})

test("unsafe or unbounded SVG never renders", async () => {
  for (const content of [
    '<image href="file:///tmp/picture.png"/>', '<image href="https://example.invalid/p.png"/>',
    '<use xlink:href="#self"/>', '<path href="./file.svg"/>', '<script>alert(1)</script>',
    '<rect style="fill:url(data:image/png,aaa)"/>', '<style>@import "/tmp/theme.css";</style>',
    '<rect fill="url(https://example.invalid/a)"/>', '<rect fill="u&#114;l(./file)"/>',
    '<rect style="fill:u\\72l(./file)"/>', '<g onclick="x"/>', '<foreignObject/>',
    '<clipPath id="x"><path clip-path="url(#x)"/></clipPath>', '<g>'.repeat(50) + '</g>'.repeat(50),
    '<rect/>'.repeat(8193), '<path></rect>', '<?xml-stylesheet href="http://example.invalid"?>',
  ]) {
    expect(await previewImage(Buffer.from("<svg>" + content + "</svg>"), ".svg")).toBeUndefined()
  }
  for (const svg of [
    '<!DOCTYPE svg SYSTEM "file:///tmp/local.dtd">' + red, red + red, '<svg width="0" height="20"/>',
    '<svg width="10000" height="10000"/>', '<svg viewBox="0 0 -1 1"/>', '<svg width="1" width="2"/>',
    '<svg onload="x"></svg>', '<svg><g>', '<svg>' + " ".repeat(2 * 1024 * 1024) + '</svg>',
  ]) expect(await previewImage(Buffer.from(svg), ".svg")).toBeUndefined()
})

test("bounded previews decode PNG, JPEG and WebP, and only the first GIF frame", async () => {
  const canvas = createCanvas(14, 7)
  const formats = { ".png": canvas.encodeSync("png"), ".jpg": canvas.encodeSync("jpeg"), ".webp": canvas.encodeSync("webp") }
  for (const [extension, bytes] of Object.entries(formats)) {
    expect(isArtworkPath("photo" + extension)).toBe(true)
    const image = await previewImage(bytes, extension)
    try {
      expect(image?.width).toBe(14)
      expect(image?.height).toBe(7)
    } finally {
      image?.dispose()
    }
  }
  const gif = await previewImage(twoFrames, ".gif")
  try {
    expect(Array.from(gif!.raw("rgba8").data)).toEqual([255, 0, 0, 255])
  } finally {
    gif?.dispose()
  }
  expect(isArtworkPath("logo.SVG")).toBe(true)
  expect(isArtworkPath("photo.jpeg")).toBe(true)
  expect(isArtworkPath("text.txt")).toBe(false)
  expect(await previewImage(twoFrames, ".png")).toBeUndefined()
  expect(await previewImage(Buffer.from(red), ".gif")).toBeUndefined()
  expect(await previewImage(Buffer.alloc(5 * 1024 * 1024 + 1), ".png")).toBeUndefined()
  const huge = Buffer.from(twoFrames)
  huge.writeUInt16LE(5000, 6)
  huge.writeUInt16LE(5000, 8)
  expect(await previewImage(huge, ".gif")).toBeUndefined()
})

test("clipboard PNGs retain the original resolution and the first frame of animated images", async () => {
  const canvas = createCanvas(1500, 16)
  const formats = { ".png": canvas.encodeSync("png"), ".jpg": canvas.encodeSync("jpeg"), ".webp": canvas.encodeSync("webp"), ".gif": twoFrames }
  for (const [extension, bytes] of Object.entries(formats)) {
    const output = await clipboardPng({ bytes, extension })
    if (!output) throw new Error("Missing PNG for " + extension)
    if (extension === ".png") expect(output).toBe(bytes)
    const image = await previewImage(output, ".png")
    try {
      expect(image?.width).toBe(extension === ".gif" ? 1 : 1500)
      if (extension === ".gif") expect([...image!.raw("rgba8").data]).toEqual([255, 0, 0, 255])
    } finally {
      image?.dispose()
    }
  }
})

test("chat thumbnails and full previews have separate size budgets", async () => {
  const svg = '<svg width="2400" height="1800"><rect width="2400" height="1800" fill="red"/></svg>'
  const file = Buffer.from(svg)
  const { rpc, calls } = remote(file)
  const thumbnail = (await loadChatArtwork(rpc, "/workspace", { path: "art/logo.svg" }))?.image
  const full = await previewImage(file, ".svg")
  try {
    expect(calls).toEqual(["fs/stat /workspace/art", "fs/stat /workspace/art/logo.svg", "markdown/image /workspace/art/logo.svg"])
    expect(thumbnail?.width).toBe(960)
    expect(thumbnail?.height).toBe(720)
    expect(full?.width).toBe(2048)
    expect(full?.height).toBe(1536)
    expect(full!.raw("rgba8").data.at(-1)).toBe(255)
  } finally {
    thumbnail?.dispose()
    full?.dispose()
  }
})

test("raster files use the workspace Markdown image request and preserve literal filenames", async () => {
  const bytes = createCanvas(1440, 400).encodeSync("png")
  const { rpc, calls } = remote(bytes)
  const artwork = await loadChatArtwork(rpc, "/workspace", { path: "/workspace/art/100%.PNG" })
  const image = artwork?.image
  try {
    expect(artwork?.picture).toEqual({ bytes, extension: ".png" })
    expect(calls).toEqual(["fs/stat /workspace/art", "fs/stat /workspace/art/100%.PNG", "markdown/image /workspace/art/100%.PNG"])
    expect(image?.width).toBe(1080)
    expect(image?.height).toBe(300)
  } finally {
    image?.dispose()
  }
})

test("unsafe paths, symlinks and large or changed files cannot become previews", async () => {
  const { rpc, calls } = remote(Buffer.from(red))
  for (const path of ["../outside.svg", "/workspace-other/file.svg", "/etc/file.svg", "art/../file.svg", "https://host/a.svg", "x/".repeat(65) + "a.svg",
    "file:///workspace/a.svg", "//other/a.svg", "~/file.svg", "art/\0.svg", "art/test.pdf", "art\\link.svg"]) {
    expect(await loadChatArtwork(rpc, "/workspace", { path })).toBeUndefined()
  }
  expect(calls).toHaveLength(0)
  for (const symlink of ["/workspace/art", "/workspace/art/logo.svg"]) {
    const fake = remote(Buffer.from(red), symlink)
    expect(await loadChatArtwork(fake.rpc, "/workspace", { path: "art/logo.svg" })).toBeUndefined()
    expect(fake.calls.at(-1)).toBe("fs/stat " + symlink)
  }
  const large = remote(Buffer.from(red), undefined, 2 * 1024 * 1024 + 1)
  expect(await loadChatArtwork(large.rpc, "/workspace", { path: "logo.svg" })).toBeUndefined()
  expect(large.calls).toEqual(["fs/stat /workspace/logo.svg"])
  const changed = remote(Buffer.from(red), undefined, 12)
  expect(await loadChatArtwork(changed.rpc, "/workspace", { path: "logo.svg" })).toBeUndefined()
})
