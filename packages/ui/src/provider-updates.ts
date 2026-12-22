import { realpath } from "node:fs/promises"
import type { BuiltinProvider } from "./agent-providers"
import { cliOutput, installedVersion, type ProviderProgram } from "./provider-cli"
import type { ReleaseRequest } from "./update"

export type ProviderUpdate = { installed: string; latest: string }
export type ProviderStatus = { update?: ProviderUpdate; checkedAt?: number }
type ReadRelease = (provider: BuiltinProvider, cli: ProviderProgram, signal: AbortSignal) => Promise<string | undefined>
const release = /^v?((?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5}))$/
const limit = 128 * 1024

// These are the release feeds used by the installers. An update command
// can install software immediately, so it must never be used as a probe.
async function feed(provider: BuiltinProvider, cli: ProviderProgram, signal: AbortSignal): Promise<string | undefined> {
  const path = await realpath(cli.program).catch(() => cli.program)
  if (signal.aborted) return
  const brew = /\/(Cellar|Caskroom)\/(claude-code(?:@latest)?|codex|opencode)\//.exec(path)
  if (brew) {
    const type = brew[1] === "Cellar" ? "formula" : "cask"
    return `https://formulae.brew.sh/api/${type}/${brew[2]}.json`
  }
  switch (provider) {
    case "claude": {
      const doctor = await cliOutput(cli, ["doctor"], 64 * 1024, signal)
      const channel = /^Auto-update channel:\s*(stable|latest)\s*$/mi.exec(doctor ?? "")?.[1]?.toLowerCase() ?? "latest"
      return "https://downloads.claude.ai/claude-code-releases/" + channel
    }
    case "codex": return "https://registry.npmjs.org/@openai%2fcodex/latest"
    case "opencode": return "https://opencode.ai/update/api/latest/cli/npm"
    case "antigravity": {
      const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : undefined
      const os = process.platform === "win32" ? "windows" : process.platform
      if (!arch || !["darwin", "linux", "windows"].includes(os)) return
      return `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${os}_${arch}.json`
    }
  }
}

export async function readProviderRelease(provider: BuiltinProvider, cli: ProviderProgram, signal: AbortSignal,
  request: ReleaseRequest = fetch): Promise<string | undefined> {
  const url = await feed(provider, cli, signal)
  if (!url || signal.aborted) return
  const response = await request(url, {
    signal, credentials: "omit", redirect: "error", tls: { rejectUnauthorized: true },
    headers: { "Accept-Encoding": "identity" },
  })
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel()
    return
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) return
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString("utf8").trim()
  if (url.startsWith("https://downloads.claude.ai/")) return release.exec(body)?.[1]
  const data = JSON.parse(body)
  const value = data?.versions?.stable ?? data?.version
  return typeof value === "string" ? release.exec(value)?.[1] : undefined
}

/** Share only release metadata. The installed version comes from the
 * selected CLI, so an external update clears the notice on the next open. */
export class ProviderUpdates {
  private stopped = false
  private readonly releases = new Map<BuiltinProvider, {
    path: string; expires: number; latest: Promise<string | undefined>; controller: AbortController
  }>()

  constructor(private readonly read: ReadRelease = readProviderRelease) {}

  async check(provider: BuiltinProvider, cli: ProviderProgram, installed?: string): Promise<ProviderUpdate | undefined> {
    if (this.stopped) return
    const current = installed ?? await installedVersion(cli)
    if (this.stopped || !current || !release.test(current)) return
    let entry = this.releases.get(provider)
    if (!entry || entry.path !== cli.program || entry.expires <= Date.now()) {
      entry?.controller.abort()
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      const latest = this.read(provider, cli, signal).catch(() => undefined)
      entry = { path: cli.program, expires: Date.now() + 15 * 60_000, latest, controller }
      this.releases.set(provider, entry)
    }
    const latest = await entry.latest
    if (entry.controller.signal.aborted) return
    if (!latest || !release.test(latest)) {
      entry.expires = Math.min(entry.expires, Date.now() + 60_000)
      return
    }
    if (Bun.semver.order(latest, current) > 0) return { installed: current, latest }
  }

  invalidate(provider: BuiltinProvider): void {
    this.releases.get(provider)?.controller.abort()
    this.releases.delete(provider)
  }

  stop(): void {
    this.stopped = true
    for (const provider of this.releases.keys()) this.invalidate(provider)
  }
}
