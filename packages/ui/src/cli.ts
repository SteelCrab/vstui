// The command line: `vstui [folder | file]`, and VS Code's two ways to open a
// remote folder, `--remote ssh-remote+<host> <path>` and
// `--folder-uri vscode-remote://ssh-remote+<host><path>`; `--locale <id>`
// sets the display language for the run.

import { width, wrap } from "./draw"
import { t } from "./l10n"

/** What a window shows. A remote `path` is empty for the remote home folder. */
export type LaunchTarget = { kind: "local"; path?: string; original?: string; chatId?: string; projectTab?: "active" | "new" }
  | { kind: "remote"; host: string; path: string }

export type CliResult = { kind: "help" } | { kind: "version" } | { kind: "update" } | { kind: "error"; message: string } | { kind: "open"; target: LaunchTarget; textOnly?: true }

const SSH_PREFIX = "ssh-remote+"

/** Why ssh cannot take `host` as its destination, or null. A host that
 * starts with `-` would be read as an option. */
export function hostError(host: string): string | null {
  if (!host) return t("Type a host, such as user@host.")
  if (host.startsWith("-")) return t("The host cannot start with -: {0}", host)
  if (/[\s\u0000-\u001f\u007f]/.test(host)) return t("The host cannot contain spaces or control characters: {0}", host)
  return null
}

/** Why `path` cannot be a remote folder, or null. Empty means the home folder. */
export function remotePathError(path: string): string | null {
  if (path === "" || path === "~" || path.startsWith("~/") || path.startsWith("/")) return null
  return t("The remote folder must be an absolute path or start with ~: {0}", path)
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
    return { kind: "error", message: t("Only ssh-remote+<host> remotes are supported, not {0}.", authority) }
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
  if (!match) return { kind: "error", message: t("Not a folder URI: {0}", uri) }
  return remote(match[1]!, safeDecode(match[2] ?? ""))
}

/** The value of `--locale`, read before anything else: the other
 * arguments' messages come in its language. */
export function localeArg(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const found = option(args, i, "--locale")
    if (found) return found.value ?? null
  }
  return null
}

/** Reads the arguments after the program name. */
export function parseArgs(args: string[]): CliResult {
  const positional: string[] = []
  let result: CliResult | null = null
  let help = false
  let update = false
  let diff = false
  let textOnly = false
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!
    if (arg === "-h" || arg === "--help") help = true
    if (arg === "-V" || arg === "--version") return { kind: "version" }
    const localeOption = option(args, i, "--locale")
    if (localeOption) {
      if (!localeOption.value) return { kind: "error", message: t("--locale needs a locale such as ko or zh-tw.") }
      i = localeOption.next
      continue
    }
    if (help) {
      i++
      continue
    }
    if (arg === "--update" && !update) {
      update = true
      i++
      continue
    }
    if (arg === "--text") {
      textOnly = true
      i++
      continue
    }
    if (arg === "--diff" || arg === "-d") {
      diff = true
      i++
      continue
    }
    const remoteOption = option(args, i, "--remote")
    const uriOption = option(args, i, "--folder-uri")
    if (remoteOption) {
      if (!remoteOption.value) return { kind: "error", message: t("--remote needs an authority such as ssh-remote+user@host.") }
      const path = args[remoteOption.next]
      const takesPath = path !== undefined && !path.startsWith("-")
      result = remote(remoteOption.value, takesPath ? path : "")
      i = remoteOption.next + (takesPath ? 1 : 0)
      continue
    }
    if (uriOption) {
      if (!uriOption.value) return { kind: "error", message: t("--folder-uri needs a URI such as vscode-remote://ssh-remote+host/path.") }
      result = folderUri(uriOption.value)
      i = uriOption.next
      continue
    }
    if (arg.startsWith("-")) return { kind: "error", message: t("Unknown option {0}. See vstui --help.", arg) }
    positional.push(arg)
    i++
  }
  if (help) return { kind: "help" }
  if (update) {
    if (diff || textOnly || result || positional.length > 0) return { kind: "error", message: t("Run --update on its own.") }
    return { kind: "update" }
  }
  if (diff) {
    if (result || positional.length !== 2 || !positional[0] || !positional[1]) return { kind: "error", message: t("--diff needs two local files.") }
    result = { kind: "open", target: { kind: "local", original: positional[0], path: positional[1] } }
  }
  result ??= { kind: "open", target: positional[0] === undefined ? { kind: "local" } : { kind: "local", path: positional[0] } }
  if (textOnly && result.kind === "open") result.textOnly = true
  return result
}

/** The width of `vstui --help`. */
const USAGE_WIDTH = 78
/** Where the descriptions of options and variables start. */
const USAGE_COLUMN = 22

/** `vstui --help` in the display language. */
export function usage(): string {
  const host = `<${t("host")}>`
  const remoteFolder = t("remote folder")
  const head = t("Usage:")
  const indent = " ".repeat(width(head) + 1)
  const paragraph = (text: string) => wrap(text, USAGE_WIDTH)
  // A name, and its description from USAGE_COLUMN on; a long name has a line of its own.
  const entry = (name: string, text: string) => {
    const lines = wrap(text, USAGE_WIDTH - USAGE_COLUMN).map((line) => " ".repeat(USAGE_COLUMN) + line)
    const own = `  ${name}`
    if (width(own) + 2 > USAGE_COLUMN) return [own, ...lines]
    return [own + lines[0]!.slice(width(own)), ...lines.slice(1)]
  }
  return [
    `${head} vstui [${t("folder")} | ${t("file")}]`,
    `${indent}vstui --remote ssh-remote+${host} [${remoteFolder}]`,
    `${indent}vstui --folder-uri vscode-remote://ssh-remote+${host}/<${remoteFolder}>`,
    "",
    ...paragraph(t("Use a terminal with the Kitty graphics protocol or run vstui --text.")),
    "",
    ...paragraph(t("Opens the folder, or the file and its folder. A file that does not exist yet is created when you save it.")),
    "",
    ...paragraph(
      t(
        "With --remote or --folder-uri, opens a folder on another machine over SSH (Remote-SSH). {0} is what ssh takes: user@host or a Host of the SSH config. vstui-server is installed on the host when it is missing. Without a remote folder, the remote home folder opens. The current folder shows while it connects, and stays open if the connection fails.",
        host,
      ),
    ),
    "",
    t("Options:"),
    ...entry(`--locale <${t("locale")}>`, t("The display language of this run, such as ko or zh-tw. Configure Display Language sets it for every run.")),
    ...entry("-d, --diff A B", t("Compare two files.")),
    ...entry("--text", t("Plain Text")),
    ...entry("--update", t("Install the latest stable version of vstui.")),
    ...entry("-V, --version", t("Show the version.")),
    ...entry("-h, --help", t("Shows this help.")),
    "",
    t("Environment:"),
    ...entry("VSTUI_SERVER", t("path of the vstui-server binary")),
    ...entry("VSTUI_ICONS", t('"nerd" draws one-cell Nerd Font icons, "unicode" plain symbols')),
    ...entry("VSTUI_CONFIG_DIR", t("folder of the user settings.json and argv.json (default ~/.config/vstui)")),
    ...entry("VSTUI_EXTENSIONS_DIR", t("folder of the installed extensions (default ~/.vstui/extensions)")),
    ...entry(t("System default") + ", LC_ALL, LC_MESSAGES, LANGUAGE, LANG", t("the display language when neither --locale nor argv.json sets one")),
  ].join("\n")
}

