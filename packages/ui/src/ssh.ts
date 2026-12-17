// Remote-SSH: starts vstui-server on another host through ssh, installing it
// there first when it is missing or another version.

import type { InitializeResult, RemoteSshSettings } from "@vstui/protocol"
import { appendFileSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { hostError } from "./cli"
import { t } from "./l10n"
import { killGroup, spawnRpc, type ServerProcess } from "./rpc"

/** A server running on a remote host, initialized with its folder. */
export type RemoteSession = ServerProcess & { host: string; init: InitializeResult; logPath: string }

/** A connection that failed. The message is for the person: what happened and
 * what to do. */
export class RemoteError extends Error {}

export type ConnectOptions = {
  host: string
  /** Absolute, `~`-relative, or empty for the remote home folder. */
  path: string
  settings: RemoteSshSettings
  /** The local vstui-server binary: its version is the one wanted, and it is
   * what gets installed. */
  localServer: string
  /** Gets ssh's stderr. */
  logPath: string
  onProgress?: (text: string) => void
  /** Aborting stops the ssh process at work, and the connection fails. */
  signal?: AbortSignal
}

/** `text` as one single-quoted shell word. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/** A remote path as a shell word: a leading `~` or `~/` becomes `"$HOME"`,
 * the rest is quoted, so nothing else in it is expanded. */
export function remotePathWord(path: string): string {
  if (path === "~") return `"$HOME"`
  if (path.startsWith("~/")) return `"$HOME"/${shellQuote(path.slice(2))}`
  return shellQuote(path)
}

/** ssh's options: no terminal, no password prompt, and keepalives, so a
 * connection that stops answering ends instead of hanging the window. */
const SSH_OPTIONS = [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=20",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=3",
]

/** The ssh command line that runs `script` with `sh` on `host`. ssh joins its
 * arguments into one line for the login shell, which may not be `sh`, so the
 * script goes as one quoted word to `sh -c`; it has no newline, which a csh
 * login shell would refuse inside quotes. */
export function sshArgs(settings: RemoteSshSettings, host: string, script: string): string[] {
  const config = settings.configFile ? ["-F", configPath(settings.configFile)] : []
  return [settings.path, ...SSH_OPTIONS, ...config, host, `sh -c ${shellQuote(script)}`]
}

/** The config file as the server's host list reads it: a leading `~/` or a
 * relative path is under this machine's home folder. */
function configPath(path: string): string {
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  return isAbsolute(path) ? path : join(homedir(), path)
}

/** Prints the remote home, platform, and the version of the server there. */
export function probeScript(serverPath: string): string {
  return [
    `p=${remotePathWord(serverPath)}`,
    `printf 'home=%s\\nos=%s\\narch=%s\\n' "$HOME" "$(uname -s)" "$(uname -m)"`,
    `if [ -x "$p" ]; then printf 'version=%s\\n' "$("$p" --version 2>/dev/null | head -n 1)"; fi`,
  ].join("; ")
}

/** Writes stdin to a temp name next to the server path, then moves it there. */
export function installScript(serverPath: string): string {
  return [
    `p=${remotePathWord(serverPath)}`,
    `t="$p.tmp.$$"`,
    `mkdir -p "$(dirname "$p")" && cat > "$t" && chmod +x "$t" && mv -f "$t" "$p" || { rm -f "$t"; exit 1; }`,
  ].join("; ")
}

/** The last non-blank lines of some output, joined into one line. */
export function lastLines(text: string, count = 3): string {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-count)
    .join(" ")
}

/** Why ssh failed, with what to do for the usual causes. */
function sshFailure(host: string, stderr: string, code: number): RemoteError {
  const said = lastLines(stderr) || t("ssh exited with code {0}", code)
  let hint = ""
  if (/Permission denied|password/i.test(stderr)) hint = t("Use a key or ssh-agent: vstui cannot type a password (BatchMode=yes).")
  else if (/Host key verification failed/i.test(stderr)) hint = t("Run ssh {0} once in a terminal to accept its host key.", host)
  return new RemoteError([t("Could not connect to {0}: {1}.", host, said.replace(/\.$/, "")), hint].filter(Boolean).join(" "))
}

type Run = { code: number; stdout: string; stderr: string }

/** Runs a script on the host and waits for it. `input` is a file sent as stdin. */
async function runRemote(options: ConnectOptions, script: string, input?: string): Promise<Run> {
  const argv = sshArgs(options.settings, options.host, script)
  let proc
  try {
    proc = Bun.spawn(argv, {
      stdin: input ? Bun.file(input) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
      detached: true,
    })
  } catch {
    throw new RemoteError(t("Cannot run {0}. Set remote.SSH.path to the ssh program.", options.settings.path))
  }
  const abort = () => killGroup(proc.pid, "SIGTERM")
  options.signal?.addEventListener("abort", abort)
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  options.signal?.removeEventListener("abort", abort)
  if (stderr) appendFileSync(options.logPath, stderr)
  cancelled(options)
  return { code, stdout, stderr }
}

/** Throws when the connection was cancelled. */
function cancelled(options: ConnectOptions): void {
  if (options.signal?.aborted) throw new RemoteError(t("Cancelled the connection to {0}.", options.host))
}

/** `key=value` lines as a map. */
function fields(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=")
    if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1))
  }
  return map
}

function runLocal(argv: string[]): string {
  const r = Bun.spawnSync(argv, { stdin: "ignore", stderr: "ignore" })
  return r.stdout.toString().trim()
}

/** The workspace folder for `initialize`: `~` is the remote home; empty means
 * the server's working folder, which ssh makes the home folder. */
function remoteRoot(path: string, home: string): string | undefined {
  if (path === "") return undefined
  if (path === "~") return home
  if (path.startsWith("~/")) return `${home}/${path.slice(2)}`
  return path
}

/** Connects: checks the server on the host, installs it when needed, then
 * starts it and opens the folder. Throws a `RemoteError` that says why not. */
export async function connectRemote(options: ConnectOptions): Promise<RemoteSession> {
  const { host, settings } = options
  const bad = hostError(host)
  if (bad) throw new RemoteError(bad)
  options.onProgress?.(t("Connecting to {0}…", host))
  const probe = await runRemote(options, probeScript(settings.serverPath))
  if (probe.code === 255) throw sshFailure(host, probe.stderr, probe.code)
  const remote = fields(probe.stdout)
  const home = remote.get("home")
  if (!home) throw sshFailure(host, probe.stderr, probe.code)

  const wanted = runLocal([options.localServer, "--version"])
  const found = remote.get("version")
  if (found !== wanted) {
    if (!settings.installServer && found === undefined) {
      throw new RemoteError(t("vstui-server is not on {0} at {1}, and remote.SSH.installServer is off.", host, settings.serverPath))
    }
    if (settings.installServer) {
      const platform = `${remote.get("os") ?? "?"} ${remote.get("arch") ?? "?"}`
      const local = `${runLocal(["uname", "-s"])} ${runLocal(["uname", "-m"])}`
      if (platform !== local) {
        throw new RemoteError(
          t("{0} runs {1}, but this vstui-server is built for {2}. Put a vstui-server built for {1} at {3} on {0}.", host, platform, local, settings.serverPath),
        )
      }
      options.onProgress?.(t("Installing vstui-server on {0}…", host))
      const install = await runRemote(options, installScript(settings.serverPath), options.localServer)
      if (install.code === 255) throw sshFailure(host, install.stderr, install.code)
      if (install.code !== 0) {
        throw new RemoteError(t("Could not install vstui-server on {0}: {1}", host, lastLines(install.stderr) || t("exit code {0}", install.code)))
      }
    }
  }

  const argv = sshArgs(settings, host, `exec ${remotePathWord(settings.serverPath)}`)
  let server: ServerProcess
  try {
    server = spawnRpc(argv, { cwd: homedir(), logPath: options.logPath })
  } catch {
    throw new RemoteError(t("Cannot run {0}. Set remote.SSH.path to the ssh program.", settings.path))
  }
  const root = remoteRoot(options.path, home)
  const abort = () => server.kill()
  options.signal?.addEventListener("abort", abort)
  try {
    const init = await server.client.call("initialize", root === undefined ? {} : { root })
    cancelled(options)
    return { ...server, host, init, logPath: options.logPath }
  } catch (e) {
    await server.stop()
    cancelled(options)
    if (e instanceof Error && /exited with code/.test(e.message)) {
      throw sshFailure(host, readFileSync(options.logPath, "utf8"), await server.exited)
    }
    const why = e instanceof Error ? e.message : String(e)
    throw new RemoteError(root === undefined ? t("Cannot open the home folder on {0}: {1}", host, why) : t("Cannot open {0} on {1}: {2}", root, host, why))
  } finally {
    options.signal?.removeEventListener("abort", abort)
  }
}
