import { spawn } from "node:child_process"
import { basename, isAbsolute } from "node:path"
import type { AgentEvent } from "@vstui/protocol"
import { usageProgram, type ModelUsage, type ModelUsageSnapshot } from "./model-usage"
import { accountIdPattern } from "./provider-accounts"
import { usageIcon } from "./usage-icons"

type Window = { window: string; percent: number; resetsAt?: number }
const windowNames = {
  seven_day: "weekly", five_hour: "5h", seven_day_sonnet: "Sonnet · 7d", seven_day_opus: "Opus · 7d", seven_day_fable: "Fable · 7d",
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

function windowName(row: Record<string, unknown>): string | undefined {
  const scope = record(row.scope) ? row.scope : undefined
  const model = scope && record(scope.model) ? scope.model.display_name : undefined
  if (typeof model === "string" && model.trim() && model.length <= 24 && !/[\u0000-\u001f\u007f-\u009f]/.test(model)) {
    if (row.group === "weekly" || row.kind === "weekly_scoped") return model + " · 7d"
  }
  if (row.kind === "weekly_scoped" || scope?.model || scope?.surface) return
  switch (row.kind ?? row.group) {
    case "weekly": case "weekly_all": case "seven_day": return "weekly"
    case "session": case "five_hour": return "5h"
  }
}

/** The SDK report uses percentages and ISO reset times. A status-line
 * snapshot instead supplies used_percentage and Unix seconds. */
export function claudeWindows(limits: unknown): Window[] {
  if (!record(limits)) return []
  const found = new Map<string, Window>()
  function add(window: string | undefined, percent: unknown, reset: unknown) {
    if (!window || typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return
    const seconds = typeof reset === "string" ? Date.parse(reset) / 1000 : reset
    const value: Window = { window, percent }
    if (seconds != null) {
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= Date.now() / 1000 || seconds > 0xffffffff) return
      value.resetsAt = Math.floor(seconds)
    }
    found.set(window, value)
  }
  if (Array.isArray(limits.limits)) for (const row of limits.limits.slice(0, 16)) {
    if (record(row)) add(windowName(row), row.percent, row.resets_at)
  }
  for (const [key, name] of Object.entries(windowNames)) {
    const row = limits[key]
    if (record(row) && !found.has(name)) add(name, row.used_percentage ?? row.utilization, row.resets_at)
  }
  return [...found.values()]
}

/** Only explicit refresh starts a CLI. Send one control request, never a
 * user prompt. Older or signed-out CLIs can return an empty report. */
export async function readClaudeUsage(setting: string, directory?: string): Promise<Window[]> {
  if (directory !== undefined && (!isAbsolute(directory) || !accountIdPattern.test(basename(directory)))) return []
  const cli = await usageProgram(setting, "claude")
  if (!cli) return []
  return new Promise<Window[]>(resolve => {
    const child = spawn(cli.program, [
      "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
    ], {
      cwd: cli.home, stdio: ["pipe", "pipe", "ignore"],
      env: { ...cli.env, DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
        ...(directory ? { CLAUDE_CONFIG_DIR: directory } : {}) },
    })
    let done = false
    const timer = setTimeout(() => finish(), 5000)
    function finish(rows: Window[] = []) {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill("SIGKILL")
      resolve(rows)
    }
    child.once("error", () => finish())
    child.once("close", () => finish())
    child.stdin.on("error", () => finish())
    child.stdout.on("error", () => finish())
    let buffer = ""
    let received = 0
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      received += chunk.length
      if (received > 256 * 1024) return finish()
      buffer += chunk
      let end: number
      while (!done && (end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (!line.trim()) continue
        let event: unknown
        try { event = JSON.parse(line) } catch { return finish() }
        if (!record(event) || event.type !== "control_response" || !record(event.response)) continue
        const result = event.response
        if (result.request_id !== "quota") continue
        if (result.subtype !== "success" || !record(result.response)) return finish()
        return finish(claudeWindows(result.response.rate_limits))
      }
    })
    const request = { type: "control_request", request_id: "quota", request: { subtype: "get_usage", skip_behaviors: true } }
    child.stdin.write(JSON.stringify(request) + "\n")
  })
}

/** Retain only numbers scoped to the account that actually made the request. */
export class ClaudeUsage {
  private readonly current = new Map<string, { row: ModelUsage; observed: number; expires: number }>()
  expiresAt = Infinity

  observe(accountId: string | undefined, event: Extract<AgentEvent, { type: "quota" }>): void {
    if (!Object.values(windowNames).includes(event.window) || !Number.isInteger(event.basisPoints) || event.basisPoints < 0 || event.basisPoints > 10000) return
    this.update(accountId, [{ window: event.window, percent: event.basisPoints / 100, resetsAt: event.resetsAt ?? undefined }])
  }

  update(accountId: string | undefined, rows: Window[], observed = Date.now()): void {
    for (const row of rows) {
      const key = (accountId ?? "") + "/" + row.window
      const expires = Math.min(row.resetsAt == null ? Infinity : row.resetsAt * 1000, observed + 300_000)
      if (expires <= Date.now() || (this.current.get(key)?.observed ?? 0) > observed) continue
      this.current.set(key, { row: { name: "Claude", accountId, ...row }, observed, expires })
    }
  }

  merge(snapshot: ModelUsageSnapshot): ModelUsage[] {
    this.expiresAt = Infinity
    if (!this.current.size) return snapshot.items
    const items = snapshot.items.slice()
    const priority = (row: ModelUsage) => row.window === "weekly" ? 0 : row.window === "5h" ? 1 : 2
    const live = [...this.current.entries()].sort(([, a], [, b]) => priority(a.row) - priority(b.row))
    for (const [key, { row, observed, expires }] of live) {
      if (expires <= Date.now()) {
        this.current.delete(key)
        continue
      }
      this.expiresAt = Math.min(this.expiresAt, expires)
      const matches = (item: ModelUsage) => usageIcon(item.name) === "claude" && item.accountId === row.accountId
      const index = items.findIndex(item => matches(item) && (!item.window || row.window === item.window))
      if (index < 0) items.push(row)
      else if (observed >= (snapshot.updatedAt ?? 0) || items[index]!.percent === null) items[index] = row
    }
    return items
  }
}
