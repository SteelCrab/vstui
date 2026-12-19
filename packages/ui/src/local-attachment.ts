// Local image and text attachments use the same path rules, including in a remote workspace.
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, readdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { pickMenu, type Item, type MenuHost } from "./menu-host"

const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
export const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i

export function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function localPath(line: string, root: string): string | undefined {
  let path = line.trim().replace(/^(['"])(.*)\1$/, "$2")
  if (!path || UNSAFE.test(path)) return
  if (path.startsWith("file://")) {
    try { path = fileURLToPath(path) } catch { return }
  } else if (/^[a-z]+:\/\//i.test(path)) return
  if (UNSAFE.test(path)) return
  if (path.startsWith("~/")) path = resolve(homedir(), path.slice(2))
  return resolve(root, path.replace(/\\([ ()'"&\[\]])/g, "$1"))
}

/** Check the opened descriptor, then read at most the approved size. */
export async function readAttachment(path: string, limit: number, invalid: () => Error, root?: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > limit) throw invalid()
    if (root) {
      const current = await lstat(path)
      if (stat.nlink !== 1 || stat.dev !== current.dev || stat.ino !== current.ino ||
          await realpath(path) !== resolve(await realpath(root), relative(root, path))) throw invalid()
    }
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const { bytesRead } = await file.read(bytes, offset, stat.size - offset, offset)
      if (!bytesRead) throw invalid()
      offset += bytesRead
    }
    const after = await file.stat()
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw invalid()
    return bytes
  } finally {
    await file.close()
  }
}

export async function browseAttachments(
  host: MenuHost, dir: string, title: string, accept: (name: string) => boolean, attach: (path: string) => Promise<void>,
): Promise<void> {
  const parent = dirname(dir)
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter(e => !UNSAFE.test(e.name) && (e.isDirectory() || (e.isFile() && accept(e.name))))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  const items: Item[] = []
  const browse = (path: string) => browseAttachments(host, path, title, accept, attach)
  if (parent !== dir) items.push({ label: "..", detail: parent, run: () => browse(parent) })
  for (const entry of entries) {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) items.push({ label: entry.name + "/", run: () => browse(path) })
    else items.push({ label: entry.name, run: () => attach(path) })
  }
  pickMenu(host, title, items)
}
