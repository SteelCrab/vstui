import { execFile } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import type { ModelUsage } from "./model-usage"

const dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", join(homedir(), ".local", "bin")]

/** Resolve only known installation locations, never the workspace PATH. */
export function antigravityProgram(setting?: unknown): string | undefined {
  const program = typeof setting === "string" && setting ? setting : "agy"
  if (!isAbsolute(program) && !/^[a-z0-9][a-z0-9._-]*$/i.test(program)) return
  const paths = isAbsolute(program) ? [program] : dirs.map(dir => join(dir, program))
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {
      // Try the next supported installation location.
    }
  }
}

function parseUsage(output: string): ModelUsage[] {
  const data: unknown = JSON.parse(output)
  if (!data || typeof data !== "object" || !("status" in data) || data.status !== "SUCCESS"
    || !("response" in data) || typeof data.response !== "string") return []
  const items: ModelUsage[] = []
  for (const line of data.response.split("\n")) {
    const [group, label, remaining, reset] = line.split("\t").map(value => value.trim())
    if (!group || !/^[a-z0-9 .+()/_-]{1,48}$/i.test(group) || !label || !remaining || !reset) continue
    const period = /^five hour limit remaining$/i.test(label) ? "5h" : /^weekly limit remaining$/i.test(label) ? "weekly" : undefined
    if (!period || !/^\d{1,3}(?:\.\d+)?%$/.test(remaining)) continue
    const left = Number(remaining.slice(0, -1))
    const expires = Date.parse(reset)
    if (left > 100 || !Number.isFinite(expires)) continue
    const percent = expires <= Date.now() ? null : 100 - left
    items.push({ name: "Antigravity", percent, window: group + " · " + period, resetsAt: Math.floor(expires / 1000) })
  }
  return items
}

/** User-triggered quota check. Never propagate raw CLI output or errors. */
export async function readAntigravityUsage(program = antigravityProgram()): Promise<ModelUsage[]> {
  if (!program || !isAbsolute(program)) return []
  try {
    const home = homedir()
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(program, ["usage", "--json"], {
        cwd: home, env: { HOME: home, PATH: dirs.join(delimiter) },
        timeout: 5000, maxBuffer: 64 * 1024, killSignal: "SIGKILL",
      }, (error, stdout) => error ? reject(error) : resolve(stdout))
      child.stdin?.on("error", reject).end()
    })
    return parseUsage(output)
  } catch {
    return []
  }
}
