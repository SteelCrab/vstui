import { randomUUID } from "node:crypto"
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs"
import { dirname, isAbsolute, join } from "node:path"

const maxBytes = 1024 * 1024

export function isPrivate(stat: Stats): boolean {
  return (!process.getuid || stat.uid === process.getuid()) && (stat.mode & 0o077) === 0
}

/** Only regular private files beside local user settings. Never include
 * JSON parser errors in diagnostics, as they may quote file contents. */
export function readPrivateJson(path: string, invalid: (path: string) => never): unknown {
  if (!isAbsolute(path)) invalid(path)
  const root = lstatSync(dirname(path), { throwIfNoEntry: false })
  if (root && !root.isDirectory()) invalid(dirname(path))
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || !isPrivate(stat)) invalid(path)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || !isPrivate(file) || file.nlink !== 1 || file.size > maxBytes) invalid(path)
    return JSON.parse(readFileSync(fd, "utf8"))
  } catch {
    invalid(path)
  } finally {
    closeSync(fd)
  }
}

/** Publish only complete files. A failed update leaves the old file intact. */
export function writePrivateJson(path: string, data: unknown, invalid: (path: string) => never): void {
  const text = JSON.stringify(data, null, 2) + "\n"
  if (!isAbsolute(path) || Buffer.byteLength(text) > maxBytes) invalid(path)
  const root = dirname(path)
  mkdirSync(root, { mode: 0o700, recursive: true })
  if (!lstatSync(root).isDirectory()) invalid(root)
  const temporary = join(root, "." + randomUUID() + ".tmp")
  const fd = openSync(temporary, "wx", 0o600)
  try {
    try {
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}
