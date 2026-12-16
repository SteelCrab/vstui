// The Open VSX marketplace (https://open-vsx.org): search and download.

export type GalleryExtension = {
  namespace: string
  name: string
  version: string
  displayName: string
  description: string
  downloadCount: number
}

/** A download stops past this size. */
const MAX_VSIX = 256 * 1024 * 1024
const TIMEOUT_MS = 60_000

export const DEFAULT_GALLERY = "https://open-vsx.org/api"

function httpUrl(url: string): URL {
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("The gallery URL must start with http:// or https://")
  return parsed
}

export class Gallery {
  private readonly base: string

  /** `base` is the API root, the setting `extensions.gallery.serviceUrl`. */
  constructor(base: string) {
    this.base = base.replace(/\/+$/, "")
  }

  async search(query: string, size: number): Promise<GalleryExtension[]> {
    const url = httpUrl(`${this.base}/-/search?query=${encodeURIComponent(query)}&size=${size}`)
    const body = (await this.json(url, "search")) as { extensions?: unknown[] }
    return (body.extensions ?? []).flatMap((e) => {
      const x = e as Record<string, unknown>
      if (typeof x.namespace !== "string" || typeof x.name !== "string") return []
      const text = (v: unknown) => (typeof v === "string" ? v : "")
      return [
        {
          namespace: x.namespace,
          name: x.name,
          version: text(x.version),
          displayName: text(x.displayName) || x.name,
          description: text(x.description),
          downloadCount: typeof x.downloadCount === "number" ? x.downloadCount : 0,
        },
      ]
    })
  }

  /** The VSIX of the latest version. */
  async downloadLatest(namespace: string, name: string): Promise<{ version: string; bytes: Uint8Array }> {
    const what = `${namespace}.${name}`
    const url = httpUrl(`${this.base}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)
    const info = (await this.json(url, what)) as { version?: unknown; files?: { download?: unknown } }
    const download = info.files?.download
    if (typeof download !== "string") throw new Error(`${what}: the gallery has no download for it`)
    const response = await fetch(httpUrl(download), { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) throw new Error(`${what}: the gallery answered ${response.status}`)
    const length = Number(response.headers.get("content-length") ?? 0)
    if (length > MAX_VSIX) throw new Error(`${what}: the VSIX is too large`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > MAX_VSIX) throw new Error(`${what}: the VSIX is too large`)
    return { version: typeof info.version === "string" ? info.version : "", bytes }
  }

  private async json(url: URL, what: string): Promise<unknown> {
    const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) throw new Error(`${what}: the gallery answered ${response.status}`)
    return response.json()
  }
}
