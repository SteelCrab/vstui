// Cross-platform SSH installs use the same release and integrity checks as the UI updater.
import { createHash } from "node:crypto"
import { binaryName, latestAsset, receiveRelease, ReleaseUnavailable, type ReleaseAsset, type ReleaseRequest } from "./update"

type Target = { name: string; machine?: number }

export function serverTarget(os?: string, cpu?: string, libc?: string): Target | undefined {
  const arch = cpu === "aarch64" || cpu === "arm64" ? "arm64" : cpu === "x86_64" || cpu === "amd64" ? "x64" : undefined
  if (!arch) return
  if (os === "Darwin" && arch === "arm64") return { name: binaryName("darwin", arch) }
  if (os === "Linux" && (libc === "glibc" || libc === "musl")) {
    return { name: binaryName("linux", arch, libc), machine: arch === "arm64" ? 183 : 62 }
  }
}

/** Linux executables and PIE binaries have little-endian ELF64 headers. */
export function linuxHeader(header: Buffer, size: number, machine: number): boolean {
  if (header.length < 64) return false
  const type = header.readUInt16LE(16)
  const offset = header.readBigUInt64LE(32)
  const count = header.readUInt16LE(56)
  return header.readUInt32BE(0) === 0x7f454c46 && header[4] === 2 && header[5] === 1 && header[6] === 1
    && (header[7] === 0 || header[7] === 3) && (type === 2 || type === 3)
    && header.readUInt16LE(18) === machine && header.readUInt32LE(20) === 1 && header.readBigUInt64LE(24) !== 0n
    && header.readUInt16LE(52) === 64 && header.readUInt16LE(54) === 56 && offset >= 64n
    && count > 0 && offset + BigInt(56 * count) <= BigInt(size)
}

/** scripts/package-release.py embeds a gzip member named runtime.tar. Read only
 * its server entry. Never run the launcher or unpack its paths on either host. */
async function serverBytes(asset: ReleaseAsset, target: Target, request: ReleaseRequest, signal: AbortSignal) {
  const launcher = Buffer.alloc(asset.size)
  let offset = 0
  await receiveRelease(asset, request, signal, chunk => {
    launcher.set(chunk, offset)
    offset += chunk.length
  })
  const start = launcher.indexOf("runtime.tar\0") - 10
  if (start < 0 || launcher.readUInt32BE(start) !== 0x1f8b0808) throw new Error("Missing runtime archive in " + asset.name)
  const path = "bin/vstui-server"
  const files = await new Bun.Archive(launcher.subarray(start)).files(path)
  const server = files.get(path)
  if (!server || server.size < 64 || server.size > 64 * 1024 * 1024) throw new Error("Invalid server in " + asset.name)
  const bytes = Buffer.from(await server.arrayBuffer())
  const valid = target.machine ? linuxHeader(bytes, bytes.length, target.machine)
    : bytes.readUInt32LE(0) === 0xfeedfacf && bytes.readUInt32LE(4) === 0x0100000c && bytes.readUInt32LE(12) === 2
  if (!valid) throw new Error("Wrong server platform in " + asset.name)
  return bytes
}

// Only fingerprints survive reconnects. Recheck GitHub on every connection,
// including releases whose binary changed without a version bump.
const verified = new Map<string, { release: string; server: string }>()

export async function latestServer(target: Target, remote: Map<string, string>, request: ReleaseRequest, signal?: AbortSignal) {
  const timeout = (ms: number) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
  const check = timeout(15_000)
  let asset
  try {
    asset = await latestAsset(request, target.name, check)
  } catch (error) {
    signal?.throwIfAborted()
    if (check.aborted || error instanceof ReleaseUnavailable) return
    throw error
  }
  if (!asset) throw new Error("No stable release for " + target.name)
  const current = remote.get("version") === "vstui-server " + asset.version
  const digest = remote.get("sha256")
  const previous = verified.get(target.name)
  if (current && previous?.release === asset.digest && previous.server === digest) return { version: asset.version }

  const deadline = timeout(180_000)
  const bytes = await serverBytes(asset, target, request, deadline)
  deadline.throwIfAborted()
  const server = createHash("sha256").update(bytes).digest("hex")
  verified.set(target.name, { release: asset.digest, server })
  if (current && server === digest) return { version: asset.version }
  return { version: asset.version, bytes, digest: server }
}
