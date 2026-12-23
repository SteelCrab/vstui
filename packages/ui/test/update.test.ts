import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { version } from "../package.json"
import { createUpdater } from "../src/update"
import { tempDir } from "./temp"

const latest = "https://api.github.com/repos/SteelCrab/vstui/releases/latest"
const next = "99.10.3"
const bytes = Buffer.from("verified update")
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex")
const mac = { platform: "darwin", arch: "arm64" }
const windows = { platform: "win32", arch: "x64" }
const signal = new AbortController().signal

function install() {
  const dir = tempDir("vstui update ")
  const path = join(dir, "vstui")
  writeFileSync(path, "original", { mode: 0o755 })
  function unchanged() {
    expect(readFileSync(path, "utf8")).toBe("original")
    expect(readdirSync(dir)).toEqual(["vstui"])
  }
  return { path, dir, unchanged }
}

function release(name = "vstui-aarch64-macos") {
  return {
    tag_name: "v" + next, draft: false, prerelease: false,
    assets: [{ state: "uploaded", name, size: bytes.length, digest }],
  }
}

test("each supported platform installs only its verified release asset and retains executable permissions", async () => {
  for (const [platform, arch, libc, suffix] of [
    ["darwin", "arm64", "", "aarch64-macos"],
    ["linux", "arm64", "glibc", "aarch64-linux-glibc"],
    ["linux", "arm64", "musl", "aarch64-linux-musl"],
    ["linux", "x64", "glibc", "x86_64-linux-glibc"],
    ["linux", "x64", "musl", "x86_64-linux-musl"],
    ["win32", "x64", "", "x86_64-windows.exe"],
    ["win32", "arm64", "", "aarch64-windows.exe"],
  ] as const) {
    const { path, dir } = install()
    const permissions = statSync(path).mode
    const name = "vstui-" + suffix
    const calls: string[] = []
    const found: [string, number][] = []
    const signed = "https://release-assets.githubusercontent.com/file?signature=test"
    const update = createUpdater(path, { platform, arch, libc, request: async (url, init) => {
      calls.push(url)
      expect(init).toMatchObject({ credentials: "omit", redirect: "manual", tls: { rejectUnauthorized: true } })
      expect(init.signal).toBeInstanceOf(AbortSignal)
      if (url === latest) return Response.json(release(name))
      if (url !== signed) return Response.redirect(signed)
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(bytes.subarray(0, 3))
        controller.enqueue(bytes.subarray(3))
        controller.close()
      } }))
    } })
    expect(await update(signal, version => found.push([version, calls.length]))).toEqual({ kind: "updated", version: next })
    // The version is known before the download starts.
    expect(found).toEqual([[next, 1]])
    expect(readFileSync(path)).toEqual(bytes)
    expect(statSync(path).mode).toBe(permissions)
    expect(await update(signal)).toEqual({ kind: "updated", version: next })
    expect(calls).toEqual([latest, `https://github.com/SteelCrab/vstui/releases/download/v${next}/${name}`, signed])
    if (platform === "win32") {
      expect(readFileSync(join(path + ".vstui-update", "previous.exe"), "utf8")).toBe("original")
      createUpdater(path, windows)
    }
    expect(readdirSync(dir)).toEqual(["vstui"])
  }
})

test("current or older releases never trigger a binary download", async () => {
  for (const tag_name of ["v" + version, "v0.0.0"]) {
    const { path, unchanged } = install()
    const update = createUpdater(path, { ...mac, request: async url => {
      expect(url).toBe(latest)
      return Response.json({ ...release(), tag_name })
    } })
    const found = () => { throw new Error("not a newer release") }
    expect(await update(signal, found)).toEqual({ kind: "current" })
    unchanged()
  }
})

test("rejects invalid releases, missing or duplicate assets and untrusted digests before downloading", async () => {
  const { path, unchanged } = install()
  const info = release()
  const asset = info.assets[0]!
  for (const override of [
    { draft: true }, { prerelease: true }, { tag_name: "v1.0.0-beta" }, { tag_name: "v01.2.3" },
    { tag_name: "v7.8.9/evil" }, { assets: [] }, { assets: [asset, asset] },
    ...[{ name: asset.name + ".zip" }, { size: 0 }, { size: 1024 ** 3 }, { state: "new" },
      { digest: undefined }, { digest: "sha256:abc" }].map(change => ({ assets: [{ ...asset, ...change }] })),
  ]) {
    const calls: string[] = []
    const update = createUpdater(path, { ...mac, request: async url => {
      calls.push(url)
      return Response.json({ ...info, ...override })
    } })
    await expect(update(signal)).rejects.toThrow()
    expect(calls).toEqual([latest])
    unchanged()
  }
})

test("failed, redirected, oversized, truncated and corrupt responses leave the old executable intact", async () => {
  const { path, unchanged } = install()
  for (const response of [
    new Response(null, { status: 404 }), Response.redirect("https://example.com/binary"),
    Response.redirect("http://release-assets.githubusercontent.com/binary"),
    new Response(bytes, { headers: { "Content-Length": String(bytes.length + 1) } }),
    new Response(Buffer.concat([bytes, bytes])), new Response(bytes.subarray(1)), new Response(Buffer.alloc(bytes.length)),
  ]) {
    let count = 0
    const update = createUpdater(path, { ...mac, request: async url => {
      count++
      return url === latest ? Response.json(release()) : response
    } })
    await expect(update(signal)).rejects.toThrow()
    expect(count).toBe(2)
    unchanged()
  }
})

test("cancellation aborts an in-progress transfer and removes its temporary file", async () => {
  const { path, unchanged } = install()
  const controller = new AbortController()
  const update = createUpdater(path, { ...mac, request: async url => {
    if (url === latest) return Response.json(release())
    controller.abort()
    return new Response(bytes)
  } })
  await expect(update(controller.signal)).rejects.toThrow()
  unchanged()
})

test("two applications updating from the same launcher cannot overwrite each other's installation", async () => {
  const { path, dir } = install()
  const options = { ...mac, request: async (url: string) => url === latest ? Response.json(release()) : new Response(bytes) }
  const one = createUpdater(path, options)
  const two = createUpdater(path, options)
  const results = await Promise.allSettled([one(signal), two(signal)])
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
  expect(readFileSync(path)).toEqual(bytes)
  expect(readdirSync(dir)).toEqual(["vstui"])
})

test("unsupported hosts and symlinks cannot initiate an update", async () => {
  const { path, dir } = install()
  const link = join(dir, "link")
  symlinkSync(path, link)
  let requests = 0
  const request = async () => { requests++; return Response.json(release()) }
  await expect(createUpdater(link, { ...mac, request })(signal)).rejects.toThrow()
  await expect(createUpdater(path, { platform: "linux", arch: "x64", libc: "unknown", request })(signal)).rejects.toThrow()
  await expect(createUpdater(path, { platform: "darwin", arch: "x64", request })(signal)).rejects.toThrow()
  expect(requests).toBe(0)
  expect(readFileSync(path, "utf8")).toBe("original")
})

test("network errors and invalid metadata never expose server data or signed URLs", async () => {
  const { path, unchanged } = install()
  const secret = "sensitive-test-value"
  for (const request of [
    async () => new Response(secret),
    async () => new Response(secret, { status: 403 }),
    async () => new Response(" ".repeat(1024 * 1024 + 1)),
    async (url: string) => {
      if (url === latest) return Response.json(release())
      if (!url.includes(secret)) return Response.redirect("https://release-assets.githubusercontent.com/file?token=" + secret)
      throw new Error("Failed to download " + url)
    },
  ]) {
    const update = createUpdater(path, { ...mac, request })
    await expect(update(signal)).rejects.toThrow(/^(Invalid GitHub release|Could not download the update from GitHub)$/)
    unchanged()
  }
})

test("a cancelled update does not start a request or disturb an installed executable", async () => {
  const { path, unchanged } = install()
  let count = 0
  const update = createUpdater(path, { ...mac, request: async () => { count++; return Response.json(release()) } })
  await expect(update(AbortSignal.abort())).rejects.toThrow()
  expect(count).toBe(0)
  unchanged()
})
