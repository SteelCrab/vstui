// Test helpers: a tiny zip writer and VSIX builder, so tests make their own
// archives without the network or a zip program.

import { deflateRawSync } from "node:zlib"

/** `size` overrides the size the archive states, for archives that lie. */
export type ZipFile = { name: string; data: string | Uint8Array; method?: "store" | "deflate"; size?: number }

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A zip archive of `files`, deflated unless an entry says otherwise. */
export function zip(files: ZipFile[]): Uint8Array {
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const name = new TextEncoder().encode(file.name)
    const raw = typeof file.data === "string" ? new TextEncoder().encode(file.data) : file.data
    const deflate = (file.method ?? "deflate") === "deflate"
    const data = deflate ? new Uint8Array(deflateRawSync(raw)) : raw
    const crc = crc32(raw)
    const local = new Uint8Array(30 + name.length + data.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, deflate ? 8 : 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, data.length, true)
    lv.setUint32(22, file.size ?? raw.length, true)
    lv.setUint16(26, name.length, true)
    local.set(name, 30)
    local.set(data, 30 + name.length)
    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, deflate ? 8 : 0, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, file.size ?? raw.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    central.set(name, 46)
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + end.length)
  let at = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A VSIX: the files go under `extension/`, with the manifest files VS Code writes. */
export function vsix(files: Record<string, string>): Uint8Array {
  return zip([
    { name: "[Content_Types].xml", data: "<Types/>" },
    { name: "extension.vsixmanifest", data: "<PackageManifest/>" },
    ...Object.entries(files).map(([name, data]) => ({ name: `extension/${name}`, data })),
  ])
}

/** The package.json and extension.js of a small extension. */
export function sampleExtension(options: {
  name?: string
  publisher?: string
  version?: string
  main?: string
  manifest?: Record<string, unknown>
}): Record<string, string> {
  const { name = "hello", publisher = "test", version = "1.0.0" } = options
  const manifest = { name, publisher, version, displayName: `${name} ext`, engines: { vscode: "^1.80.0" }, main: "./extension.js", ...options.manifest }
  return { "package.json": JSON.stringify(manifest, null, 2), "extension.js": options.main ?? "exports.activate = () => {}\n" }
}
