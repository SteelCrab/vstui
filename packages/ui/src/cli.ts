// The command line: `vstui [folder | file]`, and VS Code's two ways to open a
// remote folder, `--remote ssh-remote+<host> <path>` and
// `--folder-uri vscode-remote://ssh-remote+<host><path>`.

/** What a window shows. A remote `path` is empty for the remote home folder. */
export type LaunchTarget = { kind: "local"; path?: string } | { kind: "remote"; host: string; path: string }

export type CliResult = { kind: "help" } | { kind: "error"; message: string } | { kind: "open"; target: LaunchTarget }

const SSH_PREFIX = "ssh-remote+"

/** Why ssh cannot take `host` as its destination, or null. A host that
 * starts with `-` would be read as an option. */
export function hostError(host: string): string | null {
  if (!host) return "Type a host, such as user@host."
  if (host.startsWith("-")) return `The host cannot start with -: ${host}`
  if (/[\s\u0000-\u001f\u007f]/.test(host)) return `The host cannot contain spaces or control characters: ${host}`
  return null
}

/** Why `path` cannot be a remote folder, or null. Empty means the home folder. */
export function remotePathError(path: string): string | null {
  if (path === "" || path === "~" || path.startsWith("~/") || path.startsWith("/")) return null
  return `The remote folder must be an absolute path or start with ~: ${path}`
}

/** The value of `--name value` or `--name=value` at `args[i]`, and the index after it. */
function option(args: string[], i: number, name: string): { value: string | undefined; next: number } | null {
  const arg = args[i]!
  if (arg === name) return { value: args[i + 1], next: i + 2 }
  if (arg.startsWith(`${name}=`)) return { value: arg.slice(name.length + 1), next: i + 1 }
  return null
}

/** The host of an `ssh-remote+` authority. VS Code writes some hosts as hex
 * JSON such as `{"hostName":"box","user":"me"}`. */
function sshHost(authority: string): string {
  const raw = safeDecode(authority.slice(SSH_PREFIX.length))
  if (/^([0-9a-f]{2})+$/i.test(raw)) {
    try {
      const json: unknown = JSON.parse(Buffer.from(raw, "hex").toString("utf8"))
      if (json && typeof json === "object" && "hostName" in json && typeof json.hostName === "string") {
        const user = "user" in json && typeof json.user === "string" ? `${json.user}@` : ""
        return `${user}${json.hostName}`
      }
    } catch {
      // Not JSON: a host name made of hex digits.
    }
  }
  return raw
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function remote(authority: string, path: string): CliResult {
  if (!authority.startsWith(SSH_PREFIX)) {
    return { kind: "error", message: `Only ssh-remote+<host> remotes are supported, not ${authority}.` }
  }
  const host = sshHost(authority)
  const error = hostError(host) ?? remotePathError(path)
  if (error) return { kind: "error", message: error }
  return { kind: "open", target: { kind: "remote", host, path } }
}

/** A `--folder-uri`: `vscode-remote://<authority><path>` or `file://<path>`. */
function folderUri(uri: string): CliResult {
  if (uri.startsWith("file://")) return { kind: "open", target: { kind: "local", path: safeDecode(uri.slice("file://".length)) } }
  const match = /^vscode-remote:\/\/([^/]*)(\/.*)?$/.exec(uri)
  if (!match) return { kind: "error", message: `Not a folder URI: ${uri}` }
  return remote(match[1]!, safeDecode(match[2] ?? ""))
}

/** Reads the arguments after the program name. */
export function parseArgs(args: string[]): CliResult {
  const positional: string[] = []
  let result: CliResult | null = null
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!
    if (arg === "-h" || arg === "--help") return { kind: "help" }
    const remoteOption = option(args, i, "--remote")
    const uriOption = option(args, i, "--folder-uri")
    if (remoteOption) {
      if (!remoteOption.value) return { kind: "error", message: "--remote needs an authority such as ssh-remote+user@host." }
      const path = args[remoteOption.next]
      const takesPath = path !== undefined && !path.startsWith("-")
      result = remote(remoteOption.value, takesPath ? path : "")
      i = remoteOption.next + (takesPath ? 1 : 0)
      continue
    }
    if (uriOption) {
      if (!uriOption.value) return { kind: "error", message: "--folder-uri needs a URI such as vscode-remote://ssh-remote+host/path." }
      result = folderUri(uriOption.value)
      i = uriOption.next
      continue
    }
    if (arg.startsWith("-")) return { kind: "error", message: `Unknown option ${arg}. See vstui --help.` }
    positional.push(arg)
    i++
  }
  if (result) return result
  return { kind: "open", target: positional[0] === undefined ? { kind: "local" } : { kind: "local", path: positional[0] } }
}
