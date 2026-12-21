// Remote-SSH: starts vstui-server on another host through ssh, installing it
// there first when it is missing or another version.

import type { InitializeResult, RemoteSshSettings } from "@vstui/protocol"
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { hostError } from "./cli"
import { t } from "./l10n"
import { RemoteLink, type From, type LinkState } from "./remote-link"
import { killGroup, type ServerProcess } from "./rpc"
import { latestServer, linuxHeader, serverTarget } from "./server-release"
import type { ReleaseRequest } from "./update"

/** A server running on a remote host, initialized with its folder. When
 * the network drops, it reconnects to the same session on the host. */
export type RemoteSession = ServerProcess & {
  host: string
  init: InitializeResult
  logPath: string
  /** Calls `listener` when the connection drops, comes back, or ends. */
  onState: (listener: (state: LinkState) => void) => void
  /** While reconnecting: tries now. */
  retryNow: () => void
}

/** A connection that failed. The message is for the person: what happened and
 * what to do. */
export class RemoteError extends Error {}

export type ConnectOptions = {
  host: string
  /** Absolute, `~`-relative, or empty for the remote home folder. */
  path: string
  settings: RemoteSshSettings
  /** Local and separately prepared builds are available when GitHub is offline. */
  localServer: string
  releaseRequest?: ReleaseRequest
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

const hashScript = `digest() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d ' ' -f 1; }`

/** Non-interactive SSH often omits the directories used by the agent CLI
 * and its runtime. Read only PATH from a login shell, keeping startup output
 * and stdin away from the RPC stream. Never add a workspace-relative entry. */
export function serverScript(serverPath: string, attach?: { token: string; from: From }): string {
  const readPath = shellQuote(`printf '\\nvstui_path=%s\\n' "$PATH"`)
  return [
    `login_path=`,
    `case "$SHELL" in */bash|*/zsh|*/sh|*/dash|*/ksh|*/fish) ` +
      `login_path=$("$SHELL" -lc ${readPath} </dev/null 2>/dev/null | sed -n 's/^vstui_path=//p' | tail -n 1) ;; esac`,
    `set -f`, `IFS=:`, `dirs=`,
    `for dir in $login_path $PATH "$HOME/.local/bin" "$HOME/bin" "$HOME/.npm-global/bin" "$HOME/.bun/bin" ` +
      `"$HOME/.opencode/bin" "$HOME/.volta/bin" "$HOME/.nvm/current/bin" /opt/homebrew/bin /usr/local/bin; do ` +
      `case "$dir" in *:*) continue ;; /*) ;; *) continue ;; esac; ` +
      `case ":$dirs:" in *":$dir:"*) continue ;; esac; ` +
      `[ -d "$dir" ] && dirs="$dirs\${dirs:+:}$dir"; done`,
    `unset IFS`, `set +f`, `export PATH="$dirs"`,
    ...(attach ? attachScript(serverPath, attach.token, attach.from) : [`exec ${remotePathWord(serverPath)}`]),
  ].join("; ")
}

/** Runs the server through `--attach`, so the session outlives the
 * connection. An older server ignores flags it does not know, so the
 * script asks first. Then it prints the first line `--attach` would: a new
 * session runs the server as before; a lost one is gone. "plain" runs the
 * server as before at once. */
function attachScript(serverPath: string, token: string, from: From): string[] {
  if (!/^[0-9a-f]{32}$/.test(token)) throw new Error("bad session token")
  if (typeof from === "number" && !Number.isSafeInteger(from)) throw new Error("bad line count")
  const plain = `echo '{"attach":"none"}'; exec "$p"`
  if (from === "plain") return [`p=${remotePathWord(serverPath)}`, plain]
  return [
    `p=${remotePathWord(serverPath)}`,
    `case "$("$p" --capabilities </dev/null 2>/dev/null)" in attach) exec "$p" --attach ${token} ${from} ;; esac`,
    from === "new" ? plain : `echo '{"attach":"gone"}'`,
  ]
}

/** Match install.sh's platform selection on the SSH host. */
export function probeScript(serverPath: string): string {
  return [
    `p=${remotePathWord(serverPath)}`,
    hashScript,
    `os=$(uname -s)`,
    `arch=$(uname -m)`,
    `printf 'home=%s\\nos=%s\\narch=%s\\n' "$HOME" "$os" "$arch"`,
    `if [ "$os" = Linux ]; then case "$(LC_ALL=C ldd --version 2>&1)" in ` +
      `*musl*) echo libc=musl ;; *GLIBC*|*glibc*|*GNU*) echo libc=glibc ;; ` +
      `*) if [ -f "/lib/ld-musl-$arch.so.1" ]; then echo libc=musl; elif getconf GNU_LIBC_VERSION >/dev/null 2>&1; then echo libc=glibc; fi ;; esac; fi`,
    `if [ -x "$p" ]; then printf 'version=%s\\nsha256=%s\\n' "$("$p" --version 2>/dev/null | head -n 1)" "$(digest < "$p" 2>/dev/null)"; fi`,
  ].join("; ")
}

/** Check a separate build on the target before replacing an installed server. */
export function installScript(serverPath: string, expectedVersion?: string, digest?: string): string {
  const verify = !digest ? "" :
    `{ [ "$(digest < "$t")" = ${shellQuote(digest)} ] || { echo "Server checksum mismatch. Check sha256sum or shasum." >&2; false; }; } && `
  const check = expectedVersion === undefined ? "" :
    `v=$("$t" --version) && { [ "$v" = ${shellQuote(expectedVersion)} ] || { echo "Unexpected vstui-server version" >&2; false; }; } && `
  return [
    `p=${remotePathWord(serverPath)}`,
    hashScript,
    `mkdir -p "$(dirname "$p")" || exit 1`,
    `t=$(mktemp "$p.tmp.XXXXXXXX") || exit 1`,
    `cat > "$t" && ${verify}chmod 700 "$t" && ${check}mv -f "$t" "$p" || { rm -f "$t"; exit 1; }`,
  ].join("; ")
}

/** Linux executables and PIE binaries have little-endian ELF64 headers.
 * A valid header alone cannot identify the application or its version. */
function linuxExecutable(fd: number, machine: number): boolean {
  const file = fstatSync(fd)
  if (!file.isFile() || file.nlink !== 1 || !(file.mode & 0o100) || (process.getuid && file.uid !== process.getuid())) return false
  const header = Buffer.alloc(64)
  if (readSync(fd, header, 0, header.length, 0) !== header.length) return false
  return linuxHeader(header, file.size, machine)
}

/** The peer can select only a known target, never a local path. Keep the
 * validated descriptor open so the upload cannot follow a replacement file. */
function openLinuxServer(os: string | undefined, arch: string | undefined): number | undefined {
  if (os !== "Linux") return
  const target = arch === "aarch64" ? { dir: "linux-arm64", machine: 183 }
    : arch === "x86_64" ? { dir: "linux-x64", machine: 62 } : undefined
  if (!target) return
  let dir = process.env.HOME || homedir()
  if (!isAbsolute(dir)) return
  let fd: number | undefined
  try {
    for (const part of [".vstui", "servers", target.dir]) {
      dir = join(dir, part)
      if (!lstatSync(dir).isDirectory()) return
    }
    const path = join(dir, "vstui-server")
    if (!lstatSync(path).isFile()) return
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (linuxExecutable(fd, target.machine)) return fd
  } catch {
    // A missing or unreadable build uses the same manual-install instructions.
  }
  if (fd !== undefined) closeSync(fd)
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
async function runRemote(options: ConnectOptions, script: string, input?: string | number | Uint8Array): Promise<Run> {
  cancelled(options)
  const argv = sshArgs(options.settings, options.host, script)
  let proc
  try {
    proc = Bun.spawn(argv, {
      stdin: typeof input === "string" ? Bun.file(input) : input ?? "ignore",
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

async function prepareServer(options: ConnectOptions, remote: Map<string, string>): Promise<string | undefined> {
  const { host, settings } = options
  const found = remote.get("version")
  if (!settings.installServer) {
    if (found !== undefined) return
    throw new RemoteError(t("vstui-server is not on {0} at {1}, and remote.SSH.installServer is off.", host, settings.serverPath))
  }

  const os = remote.get("os")
  const arch = remote.get("arch")
  const target = serverTarget(os, arch, remote.get("libc"))
  let source: string | number | Uint8Array | undefined
  let expected: string
  let digest: string | undefined
  let release
  if (target) {
    options.onProgress?.(t("Checking for updates…"))
    try {
      release = await latestServer(target, remote, options.releaseRequest ?? fetch, options.signal)
    } catch (error) {
      cancelled(options)
      const message = error instanceof Error ? error.message : String(error)
      throw new RemoteError(t("Could not install vstui-server on {0}: {1}", host, message))
    }
    cancelled(options)
    if (!release) options.onProgress?.(t("Could not update vstui: {0}", "GitHub unavailable. Checking the installed server."))
  }
  if (release) {
    if (!release.bytes) return release.version
    source = release.bytes
    digest = release.digest
    expected = "vstui-server " + release.version
  } else {
    expected = runLocal([options.localServer, "--version"])
    if (found === expected) return
    const installed = found?.match(/^vstui-server (\d+\.\d+\.\d+)$/)?.[1]
    const localVersion = expected.match(/^vstui-server (\d+\.\d+\.\d+)$/)?.[1]
    if (installed && localVersion && Bun.semver.order(installed, localVersion) > 0) return
    const localOS = runLocal(["uname", "-s"])
    const localArch = runLocal(["uname", "-m"])
    source = os === localOS && arch === localArch ? options.localServer : openLinuxServer(os, arch)
    if (source === undefined) {
      const platform = (os ?? "?") + " " + (arch ?? "?")
      const local = localOS + " " + localArch
      const hint = t("{0} runs {1}, but this vstui-server is built for {2}. Put a vstui-server built for {1} at {3} on {0}.", host, platform, local, settings.serverPath)
      throw new RemoteError(target ? t("Could not update vstui: {0}", "GitHub unavailable. " + hint) : hint)
    }
  }

  let install: Run
  try {
    options.onProgress?.(t("Installing vstui-server on {0}…", host))
    install = await runRemote(options, installScript(settings.serverPath, expected, digest), source)
  } finally {
    if (typeof source === "number") closeSync(source)
  }
  if (install.code === 255) throw sshFailure(host, install.stderr, install.code)
  if (install.code !== 0) {
    throw new RemoteError(t("Could not install vstui-server on {0}: {1}", host, lastLines(install.stderr) || t("exit code {0}", install.code)))
  }
  return release?.version
}

/** Connects: checks the server on the host, installs it when needed, then
 * starts it and opens the folder. Throws a `RemoteError` that says why not. */
export async function connectRemote(options: ConnectOptions): Promise<RemoteSession> {
  const { host, settings } = options
  const bad = hostError(host)
  if (bad) throw new RemoteError(bad)
  options.onProgress?.(t("Connecting to {0}…", host))
  const probe = await runRemote(options, probeScript(settings.serverPath))
  if (probe.code !== 0) throw sshFailure(host, probe.stderr, probe.code)
  const remote = fields(probe.stdout)
  const home = remote.get("home")
  if (!home) throw sshFailure(host, probe.stderr, probe.code)

  const expected = await prepareServer(options, remote)
  cancelled(options)

  const link = new RemoteLink({
    host,
    argv: (token, from) => sshArgs(settings, host, serverScript(settings.serverPath, { token, from })),
    logPath: options.logPath,
  })
  const root = remoteRoot(options.path, home)
  const abort = () => link.kill()
  options.signal?.addEventListener("abort", abort)
  try {
    let attempt
    try {
      attempt = await link.connect()
    } catch {
      throw new RemoteError(t("Cannot run {0}. Set remote.SSH.path to the ssh program.", settings.path))
    }
    cancelled(options)
    if ("exit" in attempt) throw sshFailure(host, readFileSync(options.logPath, "utf8"), attempt.exit)
    const hello = attempt.hello
    if (hello.attach === "error" || hello.attach === "gone") {
      const said = hello.attach === "error" ? hello.message : "the session ended"
      throw new RemoteError(t("Could not connect to {0}: {1}.", host, said.replace(/\.$/, "")))
    }
    const init = await link.client.call("initialize", root === undefined ? {} : { root })
    cancelled(options)
    if (expected && init.serverVersion !== expected) {
      throw new RemoteError(t("Could not install vstui-server on {0}: {1}", host, "Expected version " + expected + ", received " + init.serverVersion))
    }
    // From now on a drop reconnects: the folder is open.
    link.armReconnect()
    return {
      client: link.client,
      exited: link.exited,
      stop: () => link.stop(),
      kill: (signal) => link.kill(signal),
      get pid() {
        return link.pid
      },
      onState: (listener) => link.onState(listener),
      retryNow: () => link.retryNow(),
      host,
      init,
      logPath: options.logPath,
    }
  } catch (e) {
    await link.stop()
    cancelled(options)
    if (e instanceof RemoteError) throw e
    if (e instanceof Error && /exited with code/.test(e.message)) {
      throw sshFailure(host, readFileSync(options.logPath, "utf8"), await link.exited)
    }
    const why = e instanceof Error ? e.message : String(e)
    throw new RemoteError(root === undefined ? t("Cannot open the home folder on {0}: {1}", host, why) : t("Cannot open {0} on {1}: {2}", root, host, why))
  } finally {
    options.signal?.removeEventListener("abort", abort)
  }
}
