import { imageInfo, NativeImage } from "@opentui/core"
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { RpcClient } from "./rpc"
import { graphics } from "./workspace-graphic"

export type InlinePicture = { bytes: Uint8Array; extension: string }
export type ChatArtwork = { image: NativeImage; picture: InlinePicture }
type LocalArtwork = { path: string } | { svg: string } | InlinePicture
export type ArtworkSource = LocalArtwork | { url: string } | { mermaid: string }

export function toolPicture(data: string, mimeType: string): InlinePicture | undefined {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(mimeType) || !data || data.length > Math.ceil(MAX_IMAGE / 3) * 4) return
  const bytes = Buffer.from(data, "base64")
  if (bytes.length && bytes.length <= MAX_IMAGE) return { bytes, extension: "." + mimeType.slice(6) }
}
export const MAX_SVG = 2 * 1024 * 1024
export const MAX_IMAGE = 5 * 1024 * 1024
const MAX_PIXELS = 4096 * 4096
const MAX_DIMENSION = 16384
const extensions = new Set([".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif"])

export function isArtworkPath(path: string): boolean {
  return extensions.has(extname(path).toLowerCase())
}

function fit(width: number, height: number, maxWidth: number, maxHeight: number, vector = false) {
  if (!(width >= 1 && height >= 1 && width * height <= MAX_PIXELS) || width > MAX_DIMENSION || height > MAX_DIMENSION) return
  // A viewBox alone describes coordinates, not a preferred pixel size.
  const preferred = vector ? Math.max(1, 720 / Math.max(width, height)) : 1
  const scale = Math.min(preferred, maxWidth / width, maxHeight / height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// A closed subset of static SVG. No external links, scripts, reusable
// <use> trees, filters, entity declarations or stylesheets reach the decoder.
const elements = new Set([
  "svg", "title", "desc", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "image", "linearGradient", "radialGradient", "stop", "clipPath",
])

// The generated README screenshots contain their own small PNGs. Check
// the actual format and dimensions before allowing one into the SVG.
function embeddedPixels(value: string): number {
  const prefix = "data:image/png;base64,"
  if (!value.startsWith(prefix)) return 0
  const encoded = value.slice(prefix.length)
  const bytes = Buffer.from(encoded, "base64")
  if (!bytes.length || bytes.toString("base64") !== encoded) return 0
  const { format, width, height } = imageInfo(bytes)
  return format === "png" && width <= 4096 && height <= 4096 ? width * height : 0
}

function safeValue(name: string, value: string): boolean {
  if (name === "xml:space") return value === "preserve" || value === "default"
  if (name === "xmlns") return value === "http://www.w3.org/2000/svg"
  if (name === "xmlns:xlink") return value === "http://www.w3.org/1999/xlink"
  if (name.includes(":") || /^(?:on|href|src)/i.test(name) || /[&\\@]|\/\*|:\/\//.test(value)) return false
  if (!/url\s*\(/i.test(value)) return true
  return (name === "fill" || name === "stroke" || name === "clip-path") && /^url\(#[\w.-]+\)$/.test(value)
}

/** Validate every tag before giving any XML to the native renderer. */
function svgRoot(xml: string): Map<string, string> | undefined {
  const stack: string[] = []
  const tag = /<(\/?)([a-zA-Z]+)(?=[\s/>])([^<>]*)>/y
  const attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
  let root: Map<string, string> | undefined
  let count = 0
  let embedded = 0
  let pixels = 0
  let start = 0
  while (start < xml.length) {
    const index = xml.indexOf("<", start)
    if (index < 0 || (!stack.length && xml.slice(start, index).trim())) return
    if (xml.startsWith("<!--", index)) {
      const end = xml.indexOf("-->", index + 4)
      if (end < 0) return
      start = end + 3
      continue
    }
    tag.lastIndex = index
    const match = tag.exec(xml)
    if (!match) return
    start = tag.lastIndex
    const name = match[2]!
    const tail = match[3]!.trimEnd()
    if (match[1]) {
      if (tail || stack.pop() !== name) return
      continue
    }
    if (++count > 8192 || stack.length > 48 || !elements.has(name)) return
    if (name === "svg" ? !!root : !stack.length) return
    const values = new Map<string, string>()
    const empty = tail.endsWith("/")
    const attrs = empty ? tail.slice(0, -1).trimEnd() : tail
    attr.lastIndex = 0
    while (attr.lastIndex < attrs.length) {
      const part = attr.exec(attrs)
      if (!part || values.size >= 64) return
      const key = part[1]!
      const value = (part[2] ?? part[3])!
      if (values.has(key)) return
      if (name === "image" && key === "href") {
        const area = embeddedPixels(value)
        pixels += area
        if (!area || ++embedded > 32 || pixels > 4096 * 1024) return
      } else if (!safeValue(key, value)) return
      if (key === "clip-path" && (name === "clipPath" || stack.includes("clipPath"))) return
      values.set(key, value)
    }
    if (name === "image" && !values.has("href")) return
    if (!stack.length) root = values
    if (!empty) stack.push(name)
  }
  return stack.length ? undefined : root
}

function dimension(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "100%") return fallback
  return Number(value.replace(/px$/, ""))
}

async function svgCanvas(bytes: Uint8Array, maxWidth: number, maxHeight: number) {
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim()
    .replace(/^<\?xml\s+[^<>?]*\?>\s*/, "")
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(xml)) return
  const root = svgRoot(xml)
  if (!root) return
  const box = root.get("viewBox")?.trim().split(/[\s,]+/).map(Number)
  if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0)) return
  const width = dimension(root.get("width"), box?.[2] ?? 300)
  const height = dimension(root.get("height"), box?.[3] ?? 150)
  const size = fit(width, height, maxWidth, maxHeight, !!box && !root.has("width") && !root.has("height"))
  const mod = graphics()
  if (!size || !mod) return
  const image = new mod.Image(size.width, size.height)
  // A byte source never goes through the URL or local filename loader.
  const namespace = root.has("xmlns") ? "" : ' xmlns="http://www.w3.org/2000/svg"'
  const view = box ? "" : ' viewBox="0 0 ' + width + ' ' + height + '"'
  image.src = Buffer.from(xml.replace("<svg", "<svg" + namespace + view))
  await image.decode()
  const canvas = mod.createCanvas(size.width, size.height)
  const ctx = canvas.getContext("2d")
  ctx.drawImage(image, 0, 0, size.width, size.height)
  return canvas
}

/** Generated diagrams go through the same static SVG checks as user files. */
export async function diagramPng(xml: string): Promise<InlinePicture | undefined> {
  const bytes = Buffer.from(xml)
  if (bytes.length > MAX_SVG) return
  const canvas = await svgCanvas(bytes, 1600, 1200)
  if (canvas) return { bytes: await canvas.encode("png"), extension: ".png" }
}

async function decode(bytes: Uint8Array, extension: string, maxWidth: number, maxHeight: number): Promise<NativeImage | undefined> {
  if (!bytes.length || !extensions.has(extension) || bytes.length > (extension === ".svg" ? MAX_SVG : MAX_IMAGE)) return
  try {
    if (extension === ".svg") {
      const canvas = await svgCanvas(bytes, maxWidth, maxHeight)
      if (!canvas) return
      const { width, height } = canvas
      const pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data
      return NativeImage.fromRgba(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), width, height)
    }
    const info = imageInfo(bytes)
    if (info.format !== (extension === ".jpg" ? "jpeg" : extension.slice(1))) return
    const size = fit(info.width, info.height, maxWidth, maxHeight)
    if (!size) return
    const image = NativeImage.decode(bytes)
    if (image.width === size.width && image.height === size.height) return image
    try {
      return image.resize(size)
    } finally {
      image.dispose()
    }
  } catch {
    return undefined
  }
}

/** The caller owns the decoded first frame and must dispose it when evicted. */
export function previewImage(bytes: Uint8Array, extension: string, maxSize = 2048): Promise<NativeImage | undefined> {
  return decode(bytes, extension.toLowerCase(), maxSize, maxSize)
}

/** Only called for a picture that was decoded successfully. Use its original
 * pixels, before thumbnail resizing or the viewer's checkerboard. */
export async function clipboardPng({ bytes, extension }: InlinePicture): Promise<Uint8Array | undefined> {
  if (extension === ".png") return bytes
  const mod = graphics()
  if (!mod) return
  const image = await previewImage(bytes, extension, MAX_DIMENSION)
  if (!image) return
  try {
    const canvas = mod.createCanvas(image.width, image.height)
    const ctx = canvas.getContext("2d")
    const frame = ctx.createImageData(image.width, image.height)
    image.copyTo(new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength), { format: "rgba8" })
    ctx.putImageData(frame, 0, 0)
    return canvas.encode("png")
  } finally {
    image.dispose()
  }
}

/** Retain the original bytes with the visible thumbnail. A copy must never
 * refetch a URL or silently read a different version of a workspace file. */
export async function loadChatArtwork(rpc: Pick<RpcClient, "call">, root: string, source: LocalArtwork): Promise<ChatArtwork | undefined> {
  const picture = await readPicture(rpc, root, source)
  if (!picture) return
  const image = await decode(picture.bytes, picture.extension, 1080, 720)
  if (image) return { image, picture }
}

/** Resolve relative links on the workspace machine, never on the UI machine. */
async function readPicture(rpc: Pick<RpcClient, "call">, root: string, source: LocalArtwork): Promise<InlinePicture | undefined> {
  if ("bytes" in source) return source
  if ("svg" in source) {
    if (Buffer.byteLength(source.svg) > MAX_SVG) return
    return { bytes: Buffer.from(source.svg), extension: ".svg" }
  }
  try {
    if (!isAbsolute(root) || source.path.length > 4096) return
    // Markdown links have already been decoded. A literal percent in a
    // workspace filename must refer to the same file in the full viewer.
    const link = source.path
    if (!isArtworkPath(link) || /[\p{Cc}\p{Cf}\\]|^(?:~|\/\/|[a-z][\w+.-]*:)/iu.test(link) || link.split(sep).includes("..")) return
    const path = resolve(root, link)
    const name = relative(root, path)
    if (!name || name.startsWith(".." + sep) || isAbsolute(name)) return
    const extension = extname(path).toLowerCase()
    const maxBytes = extension === ".svg" ? MAX_SVG : MAX_IMAGE
    let entry = root
    let size = 0
    const parts = name.split(sep)
    if (parts.length > 64) return
    for (const part of parts) {
      entry = join(entry, part)
      const stat = await rpc.call("fs/stat", { path: entry })
      if (stat.isSymlink) return
      if (entry !== path) {
        if (!stat.isDir) return
      } else {
        if (!stat.isFile || !(stat.size > 0 && stat.size <= maxBytes)) return
        size = stat.size
      }
    }
    const { data } = await rpc.call("markdown/image", { path, document: join(root, ".vstui-chat.md") })
    if (data.length !== Math.ceil(size / 3) * 4) return
    const bytes = Buffer.from(data, "base64")
    if (bytes.length === size) return { bytes, extension }
  } catch {
    // A broken or inaccessible link remains ordinary chat text.
  }
}
