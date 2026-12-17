// A small zip reader for VSIX files: stored and deflated entries.

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { inflateRawSync } from "node:zlib"
import { t } from "../l10n"

export type ZipEntry = { name: string; data: Uint8Array }

const END_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
/** An archive that unpacks to more than this is refused. */
const MAX_TOTAL = 512 * 1024 * 1024

function notZip(): Error {
  return new Error(t("not a zip archive"))
}

/** Whether an entry name stays inside the folder it unpacks to. */
function safeName(name: string): boolean {
  if (name.includes("\\") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return false
  return !name.split("/").some((part) => part === "..")
}

/** The files in a zip archive, in archive order; folders are left out.
 * Throws on a broken archive, an unknown compression method, or an entry
 * whose path would leave the folder it unpacks to. */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  let end = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(at) === END_SIGNATURE) {
      end = at
      break
    }
  }
  if (end < 0) throw notZip()
  const count = u16(end + 10)
  let at = u32(end + 16)
  const entries: ZipEntry[] = []
  let total = 0
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(at) !== CENTRAL_SIGNATURE) throw notZip()
    const method = u16(at + 10)
    const compressed = u32(at + 20)
    const size = u32(at + 24)
    const nameLength = u16(at + 28)
    const local = u32(at + 42)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + u16(at + 30) + u16(at + 32)
    if (!safeName(name)) throw new Error(t("unsafe path in the archive: {0}", name))
    if (name.endsWith("/")) continue
    if (local + 30 > bytes.length || u32(local) !== LOCAL_SIGNATURE) throw notZip()
    const start = local + 30 + u16(local + 26) + u16(local + 28)
    if (start + compressed > bytes.length) throw notZip()
    total += size
    if (total > MAX_TOTAL) throw new Error(t("the archive is too large"))
    const raw = bytes.subarray(start, start + compressed)
    let data: Uint8Array
    if (method === 0) data = raw.slice()
    else if (method === 8) data = inflate(raw, size, name)
    else throw new Error(t("{0}: unsupported compression method {1}", name, method))
    if (data.length !== size) throw new Error(t("{0}: wrong size", name))
    entries.push({ name, data })
  }
  return entries
}

/** Writes the entries whose name starts with `prefix` into `target`,
 * without the prefix. Returns how many files it wrote. */
export function extractZip(bytes: Uint8Array, prefix: string, target: string): number {
  const entries = readZip(bytes).filter((e) => e.name.startsWith(prefix) && e.name.length > prefix.length)
  for (const entry of entries) {
    const path = join(target, entry.name.slice(prefix.length))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, entry.data)
  }
  return entries.length
}

/** Inflates at most `size` bytes plus one, so an entry that lies about its
 * size cannot fill the memory. */
function inflate(raw: Uint8Array, size: number, name: string): Uint8Array {
  try {
    return new Uint8Array(inflateRawSync(raw, { maxOutputLength: size + 1 }))
  } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error(t("{0}: it inflates past the size the archive states", name))
    }
    throw e
  }
}
