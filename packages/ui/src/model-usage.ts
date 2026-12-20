import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, open } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join } from "node:path"
import { version } from "../package.json"
import { t } from "./l10n"
import { accountIdPattern } from "./provider-accounts"

/** Percent of quota used, or null for unknown or expired. resetsAt is a provider-supplied Unix timestamp in seconds. */
export type ModelUsage = { name: string; percent: number | null; accountId?: string; window?: string; resetsAt?: number }
export type ModelUsageSnapshot = { items: ModelUsage[]; updatedAt: number | null; error?: string }

const cacheMs = 30_000
const maxBytes = 64 * 1024
const empty = (): ModelUsageSnapshot => ({ items: [], updatedAt: null })

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function percentage(entry: Record<string, unknown>): number | null | undefined {
  const { usedPercent, used, limit } = entry
  if (usedPercent !== undefined) {
    if (usedPercent === null) return null
    return typeof usedPercent === "number" && usedPercent >= 0 && usedPercent <= 100 ? usedPercent : undefined
  }
  if (typeof used !== "number" || typeof limit !== "number" || !Number.isFinite(limit)
    || limit <= 0 || used < 0 || used > limit) return
  return (used / limit) * 100
}

type Quota = { percent: number; expires: number; window?: string; resetsAt?: number }

function windowName(minutes: unknown, secondary: boolean): string | undefined {
  if (typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes <= 0) return secondary ? "secondary" : undefined
  if (minutes === 10080) return "weekly"
  return minutes % 60 === 0 ? minutes / 60 + "h" : minutes + "m"
}

function quotaWindow(data: unknown, secondary: boolean): Quota | undefined {
  if (!record(data)) return
  const { usedPercent, resetsAt, windowDurationMins } = data
  if (typeof usedPercent !== "number" || usedPercent < 0 || usedPercent > 100
    || (resetsAt != null && (typeof resetsAt !== "number" || !Number.isSafeInteger(resetsAt)))) return
  const expires = resetsAt == null ? Date.now() + 300_000 : resetsAt * 1000
  if (expires <= Date.now()) return
  return { percent: usedPercent, expires, window: windowName(windowDurationMins, secondary), resetsAt: resetsAt ?? undefined }
}

/** Resolve the default only in known installation locations. Never search
 * the project, inherit its PATH or run a shell command from a theme. */
export async function usageProgram(setting: string, provider: "claude" | "codex") {
  const home = homedir()
  const windows = process.platform === "win32"
  const system = windows && process.env.SystemRoot && isAbsolute(process.env.SystemRoot) ? process.env.SystemRoot : undefined
  const dirs = windows ? [join(home, ".local", "bin"), ...(system ? [join(system, "System32")] : [])]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", join(home, ".local", "bin")]
  const binary = windows ? provider + ".exe" : provider
  let program = setting
  if (setting === provider || setting === binary) {
    for (const dir of dirs) {
      const path = join(dir, binary)
      if (await access(path, constants.X_OK).then(() => true, () => false)) {
        program = path
        break
      }
    }
  }
  if (!isAbsolute(program)) return
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: dirs.join(delimiter) }
  if (windows) env.USERPROFILE = home
  if (system) env.SystemRoot = system
  return { program, home, env }
}

async function codexUsage(setting: string, codexHome?: string): Promise<Quota[] | undefined> {
  if (codexHome && (!isAbsolute(codexHome) || !accountIdPattern.test(basename(codexHome)))) return
  const cli = await usageProgram(setting, "codex")
  if (!cli) return
  return new Promise<Quota[] | undefined>((resolve) => {
    const child = spawn(cli.program, ["app-server", "--listen", "stdio://"], {
      cwd: cli.home, env: { ...cli.env, ...(codexHome ? { CODEX_HOME: codexHome } : {}) },
      stdio: ["pipe", "pipe", "ignore"],
    })
    const timer = setTimeout(() => finish(), 4000)
    let done = false
    const finish = (quota?: Quota[]) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill("SIGKILL")
      resolve(quota)
    }
    const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + "\n")
    child.once("error", () => finish())
    child.once("close", () => finish())
    child.stdin.on("error", () => finish())
    child.stdout.on("error", () => finish())
    let buffer = ""
    let id = 1
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk
      if (buffer.length > maxBytes) return finish()
      let end: number
      while (!done && (end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (!line.trim()) continue
        let reply: unknown
        try { reply = JSON.parse(line) } catch { return finish() }
        if (!record(reply) || reply.id !== id || reply.method !== undefined) continue
        if (reply.error || !record(reply.result)) return finish()
        if (id === 1) {
          id = 2
          send({ method: "initialized" })
          send({ id, method: "account/rateLimits/read", params: {} })
          continue
        }
        const limits = reply.result.rateLimits
        if (!record(limits)) return finish()
        const windows = [quotaWindow(limits.primary, false), quotaWindow(limits.secondary, true)]
        finish(windows.filter((quota): quota is Quota => !!quota))
      }
    })
    send({ id, method: "initialize", params: { clientInfo: { name: "vstui", title: "vstui", version }, capabilities: null } })
  })
}

/** Only explicit refresh can query Codex. Normal reads use the local
 * quota snapshot and never inspect sessions, credentials or message logs. */
export class ModelUsageReader {
  private session?: UsageSession

  constructor(private readonly settingsPath: string) {}

  /** Use a fresh session on account switch. An in-flight reply for a
   * previous profile cannot replace the newly selected profile's cache. */
  read(force = false, codexPath?: string, codexHome?: string): Promise<ModelUsageSnapshot> {
    if (!this.session || this.session.codexHome !== codexHome) {
      this.session = new UsageSession(this.settingsPath, codexHome)
    }
    return this.session.read(force, codexPath)
  }
}

class UsageSession {
  private readonly path: string
  private cached = empty()
  private expires = 0
  private pending?: Promise<ModelUsageSnapshot>
  private querying = false
  private live?: { quotas: Quota[]; updatedAt: number }

  constructor(settingsPath: string, readonly codexHome?: string) {
    this.path = settingsPath ? join(dirname(settingsPath), "usage.json") : ""
  }

  /** codexPath must come from local user settings, never the workspace. */
  read(force = false, codexPath?: string): Promise<ModelUsageSnapshot> {
    if (this.pending) {
      if (force && codexPath && !this.querying) return this.pending.then(() => this.read(true, codexPath))
      return this.pending
    }
    if (!this.path || (!force && Date.now() < this.expires)) return Promise.resolve(this.cached)
    this.querying = force && !!codexPath
    const quota = this.querying && codexPath ? codexUsage(codexPath, this.codexHome).catch(() => undefined) : undefined
    this.pending = Promise.all([this.load(), quota]).then(([snapshot, result]) => {
      if (this.querying) this.live = result && { quotas: result, updatedAt: Date.now() }
      if (this.live) this.merge(snapshot, this.live.quotas, this.live.updatedAt)
      this.cached = snapshot
      this.pending = undefined
      return snapshot
    })
    return this.pending
  }

  private merge(snapshot: ModelUsageSnapshot, quotas: Quota[], updatedAt: number): void {
    const accountId = this.codexHome ? basename(this.codexHome) : undefined
    const matching = (row: ModelUsage) => /^(openai|codex)$/i.test(row.name) && row.accountId === accountId
    const fileTime = snapshot.updatedAt ?? 0
    for (const [i, quota] of quotas.entries()) {
      if (quota.expires <= Date.now()) continue
      const item: ModelUsage = { name: "OpenAI", percent: quota.percent }
      if (accountId) item.accountId = accountId
      if (quota.window) item.window = quota.window
      if (quota.resetsAt !== undefined) item.resetsAt = quota.resetsAt
      let index = snapshot.items.findIndex(row => matching(row) && row.window === quota.window)
      if (!i && index < 0) index = snapshot.items.findIndex(row => matching(row) && !row.window)
      if (index < 0) snapshot.items.push(item)
      else if (updatedAt >= fileTime) snapshot.items[index] = item
      snapshot.updatedAt = Math.max(fileTime, updatedAt)
      this.expires = Math.min(this.expires, quota.expires)
    }
  }

  private async load(): Promise<ModelUsageSnapshot> {
    this.expires = Date.now() + cacheMs
    try {
      const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > maxBytes) return this.invalid("usage.json")
        const data = Buffer.alloc(stat.size)
        const { bytesRead } = await file.read(data)
        if (bytesRead !== stat.size) return this.invalid("usage.json")
        return this.parse(JSON.parse(data.toString("utf8")), stat.mtimeMs)
      } finally {
        await file.close()
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") return empty()
      // JSON parse errors may include raw input. Never send those to the UI.
      return { ...empty(), error: t("Could not read {0}: {1}", "usage.json", code ?? "JSON") }
    }
  }

  private invalid(field: string): ModelUsageSnapshot {
    return { ...empty(), error: t("unexpected {0}", field) }
  }

  private parse(value: unknown, updatedAt: number): ModelUsageSnapshot {
    if (!record(value) || (value.providers === undefined && value.rateLimits === undefined)) return this.invalid("usage.json")
    const snapshot: ModelUsageSnapshot = { items: [], updatedAt }
    const names = new Set<string>()
    const add = (entry: unknown, field: string) => {
      const row = record(entry) ? entry : {}
      const name = typeof row.name === "string" ? row.name.trim() : ""
      const percent = percentage(row)
      const { accountId, window, resetsAt: reset } = row
      const key = JSON.stringify([name.toLowerCase(), accountId, window])
      if (!name || name.length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(name)
        || (accountId !== undefined && (typeof accountId !== "string" || !accountIdPattern.test(accountId)))
        || (window !== undefined && (typeof window !== "string" || !window.trim() || window.length > 32 || /[\u0000-\u001f\u007f-\u009f]/.test(window)))
        || names.has(key) || percent === undefined
        || (reset != null && (typeof reset !== "number" || !Number.isSafeInteger(reset) || reset < 0))) {
        snapshot.error ??= t("unexpected {0}", "usage.json " + field)
        return
      }
      const expires = reset == null ? Infinity : reset * 1000
      const expired = expires <= Date.now()
      if (!expired) this.expires = Math.min(this.expires, expires)
      names.add(key)
      const item: ModelUsage = { name, percent: expired ? null : percent }
      if (accountId) item.accountId = accountId
      if (window) item.window = window
      if (reset != null) item.resetsAt = reset
      snapshot.items.push(item)
    }

    if (Array.isArray(value.providers)) value.providers.forEach((entry, i) => add(entry, `providers[${i}]`))
    else if (value.providers !== undefined) snapshot.error = t("unexpected {0}", "usage.json providers")
    // Codex app-server's account/rateLimits/updated params contain a
    // RateLimitWindow with usedPercent and a Unix timestamp in seconds.
    if (value.rateLimits !== undefined) {
      const limits = record(value.rateLimits) ? value.rateLimits : {}
      for (const slot of ["primary", "secondary"] as const) {
        const data = limits[slot]
        if (slot === "secondary" && data == null) continue
        const limit = data === null ? { usedPercent: null } : data
        const window = record(limit) && windowName(limit.windowDurationMins, slot === "secondary")
        add(record(limit) && { ...limit, name: "OpenAI", window }, "rateLimits." + slot)
      }
    }
    return snapshot
  }
}
