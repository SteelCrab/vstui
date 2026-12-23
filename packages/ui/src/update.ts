import { createHash, randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, renameSync, rmdirSync, unlinkSync, type Stats } from "node:fs"
import { open, type FileHandle } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { version } from "../package.json"

const latest = "https://api.github.com/repos/SteelCrab/vstui/releases/latest"
const maxBinary = 256 * 1024 * 1024
const stable = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export type UpdateResult = { kind: "current" } | { kind: "updated"; version: string }
/** `found` hears the version of a newer release before its download starts. */
export type Updater = (signal: AbortSignal, found?: (version: string) => void) => Promise<UpdateResult>
export type ReleaseRequest = (url: string, options: BunFetchRequestInit) => Promise<Response>
export type ReleaseAsset = { version: string; name: string; size: number; digest: string }
export class ReleaseUnavailable extends Error {}

export function binaryName(platform: string, arch: string, libc?: string): string {
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null
  if (cpu && platform === "linux" && (libc === "glibc" || libc === "musl")) return `vstui-${cpu}-linux-${libc}`
  if (cpu && platform === "win32") return `vstui-${cpu}-windows.exe`
  if (cpu === "aarch64" && platform === "darwin") return "vstui-aarch64-macos"
  throw new Error("Unsupported update platform")
}

async function* download(request: ReleaseRequest, url: string, signal: AbortSignal, limit: number) {
  const options: BunFetchRequestInit = {
    headers: { "User-Agent": "vstui/" + version, "Accept-Encoding": "identity", "Cache-Control": "no-cache" },
    credentials: "omit", redirect: "manual", signal, tls: { rejectUnauthorized: true },
  }
  let unavailable = true
  try {
    signal.throwIfAborted()
    let response = await request(url, options)
    unavailable = response.status >= 500 || response.status === 429 || response.status === 403
    if (url !== latest && response.status === 302) {
      await response.body?.cancel()
      const redirect = URL.parse(response.headers.get("location") ?? "")
      if (!redirect || redirect.origin !== "https://release-assets.githubusercontent.com" || redirect.username || redirect.password) {
        throw new Error()
      }
      signal.throwIfAborted()
      response = await request(redirect.href, options)
    }
    const length = response.headers.get("content-length")
    if (response.status !== 200 || !response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
      await response.body?.cancel()
      throw new Error()
    }
    let size = 0
    for await (const chunk of response.body) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > limit) throw new Error()
      yield chunk
    }
    signal.throwIfAborted()
  } catch {
    signal.throwIfAborted()
    // Fetch errors may include a signed redirect URL.
    const message = "Could not download the update from GitHub"
    if (unavailable && url === latest) throw new ReleaseUnavailable(message)
    throw new Error(message)
  }
}

/** Remote installs also need the current release when the local UI is up to date. */
export async function latestAsset(request: ReleaseRequest, name: string, signal: AbortSignal, newerThan?: string): Promise<ReleaseAsset | null> {
  const chunks: Uint8Array[] = []
  for await (const chunk of download(request, latest, signal, 1024 * 1024)) chunks.push(chunk)
  let release
  try {
    release = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new Error("Invalid GitHub release")
  }
  const tag = release?.tag_name
  if (typeof tag !== "string" || !stable.test(tag) || release.draft !== false || release.prerelease !== false) {
    throw new Error("Expected a stable release")
  }
  const next = tag.slice(1)
  if (newerThan && Bun.semver.order(next, newerThan) <= 0) return null
  const matches = Array.isArray(release.assets) ? release.assets.filter((asset: { name?: unknown }) => asset?.name === name) : []
  const asset = matches[0]
  if (matches.length !== 1 || asset.state !== "uploaded" || !Number.isSafeInteger(asset.size)
    || asset.size < 1 || asset.size > maxBinary || typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error("Invalid release asset")
  }
  return { version: next, name, size: asset.size, digest: asset.digest }
}

/** Do not publish or use the received bytes until both size and digest match. */
export async function receiveRelease(asset: ReleaseAsset, request: ReleaseRequest, signal: AbortSignal, write: (chunk: Uint8Array) => void | Promise<void>) {
  const url = `https://github.com/SteelCrab/vstui/releases/download/v${asset.version}/${asset.name}`
  const hash = createHash("sha256")
  let size = 0
  for await (const chunk of download(request, url, signal, asset.size)) {
    hash.update(chunk)
    size += chunk.length
    await write(chunk)
  }
  if (size !== asset.size || "sha256:" + hash.digest("hex") !== asset.digest) throw new Error("Update checksum mismatch")
}

async function stage(file: FileHandle, asset: ReleaseAsset, request: ReleaseRequest, signal: AbortSignal, mode: number) {
  try {
    await receiveRelease(asset, request, signal, chunk => file.writeFile(chunk))
    if (process.platform !== "win32") await file.chmod(mode & 0o777)
    await file.sync()
  } finally {
    await file.close()
  }
}

// Serialize the final check and swap across processes. Windows allows a running
// launcher to be renamed but may defer deleting it until the next start.
function replace(executable: string, original: Stats, path: string, windows: boolean) {
  const lock = executable + ".vstui-update"
  const backup = join(lock, "previous.exe")
  mkdirSync(lock, { mode: 0o700 })
  try {
    const now = lstatSync(executable)
    if (!now.isFile() || now.ino !== original.ino || now.dev !== original.dev ||
      now.size !== original.size || now.ctimeMs !== original.ctimeMs) throw new Error("The installed executable changed")
    if (windows) renameSync(executable, backup)
    try {
      renameSync(path, executable)
    } catch (error) {
      if (windows) renameSync(backup, executable)
      throw error
    }
  } finally {
    try { rmdirSync(lock) } catch { /* A Windows backup is still in the directory. */ }
  }
}

/** Capture the launcher's identity once, before another instance can install an update. */
export function createUpdater(executable: string, options: {
  request?: ReleaseRequest; platform?: string; arch?: string; libc?: string
} = {}): Updater {
  const { platform = process.platform, arch = process.arch, libc = process.env.OPENTUI_LIBC, request = fetch } = options
  const windows = platform === "win32"
  let original: Stats | undefined
  if (isAbsolute(executable)) {
    try { original = lstatSync(executable) } catch { /* Report unavailable installations only when asked to update. */ }
  }
  if (windows && original?.isFile()) {
    const lock = executable + ".vstui-update"
    try {
      if (lstatSync(lock).isDirectory()) {
        unlinkSync(join(lock, "previous.exe"))
        rmdirSync(lock)
      }
    } catch { /* The previous launcher may still be running. */ }
  }
  let installed: UpdateResult | undefined
  return async (signal, found) => {
    signal.throwIfAborted()
    if (!original?.isFile()) throw new Error("No installed executable")
    if (installed) return installed
    const name = binaryName(platform, arch, libc)
    const asset = await latestAsset(request, name, AbortSignal.any([signal, AbortSignal.timeout(15_000)]), version)
    if (!asset) return { kind: "current" }
    found?.(asset.version)
    const path = join(dirname(executable), `.vstui-${randomUUID()}.part`)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
    const file = await open(path, "wx", 0o600)
    try {
      await stage(file, asset, request, deadline, original.mode)
      deadline.throwIfAborted()
      replace(executable, original, path, windows)
      installed = { kind: "updated", version: asset.version }
      return installed
    } catch (error) {
      try { unlinkSync(path) } catch { /* Preserve the original update error. */ }
      throw error
    }
  }
}
