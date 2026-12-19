import { lookup } from "node:dns/promises"
import { isIPv4 } from "node:net"
import { MAX_IMAGE, MAX_SVG, type InlinePicture } from "./chat-artwork"

const formats = new Map([
  ["image/png", ".png"], ["image/jpeg", ".jpg"], ["image/gif", ".gif"],
  ["image/webp", ".webp"], ["image/svg+xml", ".svg"],
])

/** Only a fully qualified DNS name on the default HTTPS port. No IP
 * literals, embedded credentials or local machine names. */
export function remoteImageUrl(value: string): URL | undefined {
  if (value.length > 4096 || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\p{Cc}\p{Cf}\s\\]/u.test(value)) return
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port) return
  const host = url.hostname
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return
  if (/\.(?:local|localhost|internal|home|lan|onion|arpa|invalid)$/.test(host)) return
  url.hash = ""
  return url
}

/** Use IPv4 only, excluding private, link-local, shared, reserved,
 * documentation, multicast and cloud control-plane addresses. */
function publicAddress(address: string): boolean {
  if (!isIPv4(address)) return false
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number)
  if (!a || a === 10 || a === 127 || a >= 224 || address === "168.63.129.16") return false
  if (a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99)) return false
  if (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) return false
  return !(a === 203 && b === 0 && c === 113)
}

type Network = {
  resolve(host: string): Promise<string[]>
  request(url: URL, options: BunFetchRequestInit): Promise<Response>
}

const network: Network = {
  resolve: async host => (await lookup(host, { family: 4, all: true })).map(record => record.address),
  request: (url, options) => fetch(url, options),
}

async function readResponse(response: Response): Promise<InlinePicture | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return
  try {
    if (response.status !== 200 || response.redirected) return
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    const extension = formats.get(type ?? "")
    const encoding = response.headers.get("content-encoding")
    if (!extension || encoding && encoding !== "identity") return
    const limit = extension === ".svg" ? MAX_SVG : MAX_IMAGE
    const length = response.headers.get("content-length")
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) return
    let size = 0
    const chunks: Uint8Array[] = []
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit || chunks.length >= 8192) return
      chunks.push(value)
    }
    if (!size || length !== null && size !== Number(length)) return
    return { extension, bytes: Buffer.concat(chunks, size) }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

/** Shared by visible chat panes in one workspace. Only compressed source
 * bytes are cached. Native thumbnails live and die with their visible slots. */
export class ChatRemoteImages {
  private readonly pending = new Map<string, Promise<InlinePicture | undefined>>()
  private readonly cache = new Map<string, InlinePicture | undefined>()
  private bytes = 0

  constructor(readonly allowed: () => boolean, private net: Network = network, private timeout = 8000) {}

  async read(value: string): Promise<InlinePicture | undefined> {
    if (!this.allowed()) return
    const url = remoteImageUrl(value)
    if (!url) return
    const key = url.href
    if (this.cache.has(key)) return this.cache.get(key)
    const existing = this.pending.get(key)
    if (existing) return existing
    if (this.pending.size >= 4) return
    const signal = AbortSignal.timeout(this.timeout)
    const expired = new Promise<undefined>(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }))
    const load = Promise.race([this.download(url, signal), expired]).catch(() => undefined)
    this.pending.set(key, load)
    const picture = await load
    this.pending.delete(key)
    if (!this.allowed()) return
    this.cache.set(key, picture)
    this.bytes += picture?.bytes.length ?? 0
    while (this.cache.size > 16 || this.bytes > 2 * MAX_IMAGE) {
      const oldest = this.cache.keys().next().value!
      this.bytes -= this.cache.get(oldest)?.bytes.length ?? 0
      this.cache.delete(oldest)
    }
    return picture
  }

  private async download(url: URL, signal: AbortSignal): Promise<InlinePicture | undefined> {
    const host = url.hostname
    const addresses = await this.net.resolve(host)
    if (signal.aborted || !this.allowed() || !addresses.length || !addresses.every(publicAddress)) return
    // Pin the socket to the checked address. A second hostname lookup or
    // following a redirect here would bypass the network boundary check.
    url.hostname = addresses[0]!
    const response = await this.net.request(url, {
      headers: { Host: host, Accept: [...formats.keys()].join(", "), "Accept-Encoding": "identity", "User-Agent": "VSTUI/0.1 Chat preview" },
      tls: { serverName: host, rejectUnauthorized: true },
      credentials: "omit", redirect: "manual", proxy: false, keepalive: false, decompress: false, signal,
    })
    return readResponse(response)
  }
}
