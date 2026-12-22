import { execFile, spawn } from "node:child_process"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join } from "node:path"
import type { BuiltinProvider } from "./agent-providers"
import { accountIdPattern } from "./provider-accounts"

export const providerCommands = {
  claude: { binary: "claude", update: "update" },
  codex: { binary: "codex", update: "update" },
  antigravity: { binary: "agy", update: "update" },
  opencode: { binary: "opencode", update: "upgrade" },
} as const
export type ProviderProgram = { program: string; home: string; env: NodeJS.ProcessEnv }

/** Follow the chat's PATH order only for known installation directories.
 * An explicit executable path can come from user settings, never the project. */
export function providerProgram(provider: BuiltinProvider, setting?: unknown, directory?: string): ProviderProgram | undefined {
  if (directory !== undefined && (!isAbsolute(directory) || !accountIdPattern.test(basename(directory)))) return
  const home = homedir()
  const windows = process.platform === "win32"
  const system = windows && process.env.SystemRoot && isAbsolute(process.env.SystemRoot) ? process.env.SystemRoot : undefined
  const dirs = windows ? [join(home, ".local", "bin"), ...(system ? [join(system, "System32")] : [])]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", join(home, ".local", "bin"), join(home, ".opencode", "bin")]
  const binary = providerCommands[provider].binary
  const name = typeof setting === "string" && setting ? setting : binary
  let program = name
  if (!isAbsolute(name)) {
    if (name !== binary && !(windows && name === binary + ".exe")) return
    const path = Bun.which(windows ? binary + ".exe" : binary)
    if (!path || !dirs.includes(dirname(path))) return
    program = path
  }
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: dirs.join(delimiter), NO_COLOR: "1" }
  if (windows) env.USERPROFILE = home
  if (system) env.SystemRoot = system
  if (provider === "claude") {
    env.DISABLE_AUTOUPDATER = "1"
    env.DISABLE_TELEMETRY = "1"
    if (directory) env.CLAUDE_CONFIG_DIR = directory
  }
  if (directory && provider === "codex") env.CODEX_HOME = directory
  if (provider === "antigravity") env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  if (provider === "opencode") env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ update: "disable" })
  return { program, home, env }
}

export function cliOutput(cli: ProviderProgram, args: string[], maxBuffer: number, signal?: AbortSignal): Promise<string | undefined> {
  return new Promise(resolve => {
    const child = execFile(cli.program, args, {
      cwd: cli.home, env: cli.env, signal, timeout: 5000, maxBuffer, killSignal: "SIGKILL",
    }, (error, output) => resolve(error ? undefined : output))
    child.stdin?.on("error", () => resolve(undefined)).end()
  })
}

export function cliVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return
  return /^(?:(?:codex-cli|opencode) )?v?(\d{1,6}\.\d{1,6}\.\d{1,6})(?: \(Claude Code\))?$/.exec(value.trim())?.[1]
}

export async function installedVersion(cli: ProviderProgram): Promise<string | undefined> {
  return cliVersion(await cliOutput(cli, ["--version"], 1024))
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

/** One SDK control request with no user message. Discard all unrelated events. */
export function claudeControl(cli: ProviderProgram, subtype: "initialize" | "get_usage"): Promise<Record<string, unknown> | undefined> {
  const requestId = subtype === "initialize" ? "models" : "quota"
  return new Promise(resolve => {
    const child = spawn(cli.program, [
      "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
      ...(subtype === "initialize" ? ["--safe-mode"] : []),
    ], {
      cwd: cli.home, stdio: ["pipe", "pipe", "ignore"],
      env: cli.env,
    })
    let done = false
    const timer = setTimeout(() => finish(), 5000)
    function finish(response?: Record<string, unknown>) {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill("SIGKILL")
      resolve(response)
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
        if (result.request_id !== requestId) continue
        if (result.subtype !== "success" || !record(result.response)) return finish()
        return finish(result.response)
      }
    })
    const request = subtype === "initialize" ? { subtype } : { subtype, skip_behaviors: true }
    child.stdin.end(JSON.stringify({ type: "control_request", request_id: requestId, request }) + "\n")
  })
}
