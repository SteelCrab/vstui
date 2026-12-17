// The Open VSX marketplace (https://open-vsx.org): search and download.

import { isExtensionName, isVersion } from "./manifest"
import { t } from "../l10n"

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
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(t("The gallery URL must start with http:// or https://"))
  return parsed
}

/** Throws unless `namespace` and `name` are plain ids: they go into URLs and folder names. */
function checkId(namespace: string, name: string): void {
  if (!isExtensionName(namespace)) throw new Error(t("{0} is not a valid extension namespace", JSON.stringify(namespace)))
  if (!isExtensionName(name)) throw new Error(t("{0} is not a valid extension name", JSON.stringify(name)))
}

export class Gallery {
  private readonly base: string
  private readonly fetch: (url: URL) => Promise<Response>

  /** `base` is the API root, the setting `extensions.gallery.serviceUrl`.
   * `fetch` is for tests. */
  constructor(base: string, options: { fetch?: (url: URL) => Promise<Response> } = {}) {
    this.base = base.replace(/\/+$/, "")
    this.fetch = options.fetch ?? ((url) => fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) }))
  }

  async search(query: string, size: number): Promise<GalleryExtension[]> {
    const url = httpUrl(`${this.base}/-/search?query=${encodeURIComponent(query)}&size=${size}`)
    const body = (await this.json(url, t("Search"))) as { extensions?: unknown[] }
    return (body.extensions ?? []).flatMap((e) => {
      const x = e as Record<string, unknown>
      if (typeof x.namespace !== "string" || typeof x.name !== "string") return []
      if (!isExtensionName(x.namespace) || !isExtensionName(x.name)) return []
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

  /** The VSIX of the latest version. It downloads over https unless the
   * gallery itself is http (a URL the user set). */
  async downloadLatest(namespace: string, name: string): Promise<{ version: string; bytes: Uint8Array }> {
    checkId(namespace, name)
    const what = `${namespace}.${name}`
    const url = httpUrl(`${this.base}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)
    const info = (await this.json(url, what)) as { version?: unknown; files?: { download?: unknown } }
    const version = typeof info.version === "string" ? info.version : ""
    if (!isVersion(version)) throw new Error(t("{0}: the gallery gives the version {1}, which is not a version such as 1.2.3", what, JSON.stringify(version)))
    const download = info.files?.download
    if (typeof download !== "string") throw new Error(t("{0}: the gallery has no download for it", what))
    const downloadUrl = httpUrl(download)
    if (url.protocol === "https:" && downloadUrl.protocol !== "https:") throw new Error(t("{0}: the download is not https", what))
    const response = await this.fetch(downloadUrl)
    if (!response.ok) throw new Error(t("{0}: the gallery answered {1}", what, response.status))
    const length = Number(response.headers.get("content-length") ?? 0)
    if (length > MAX_VSIX) throw new Error(t("{0}: the VSIX is too large", what))
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > MAX_VSIX) throw new Error(t("{0}: the VSIX is too large", what))
    return { version, bytes }
  }

  private async json(url: URL, what: string): Promise<unknown> {
    const response = await this.fetch(url)
    if (!response.ok) throw new Error(t("{0}: the gallery answered {1}", what, response.status))
    return response.json()
  }
}
