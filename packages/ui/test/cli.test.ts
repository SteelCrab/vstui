import { afterEach, describe, expect, test } from "bun:test"
import { hostError, localeArg, parseArgs, usage } from "../src/cli"
import { width } from "../src/draw"
import { setMessages } from "../src/l10n"

describe("parseArgs", () => {
  test("manual updates run without opening a workspace", () => {
    expect(parseArgs(["--update"])).toEqual({ kind: "update" })
    expect(parseArgs(["--locale", "ko", "--update"])).toEqual({ kind: "update" })
    expect(parseArgs(["--update", "--help"])).toEqual({ kind: "help" })
    for (const other of [["."], ["--text"], ["--remote", "ssh-remote+box"], ["--diff", "a", "b"], ["--update"]]) {
      expect(parseArgs(["--update", ...other]).kind).toBe("error")
    }
    expect(usage()).toContain("--update")
  })

  test("no argument opens the current folder; one opens that folder or file", () => {
    expect(parseArgs([])).toEqual({ kind: "open", target: { kind: "local" } })
    expect(parseArgs(["src/a.rs"])).toEqual({ kind: "open", target: { kind: "local", path: "src/a.rs" } })
  })

  test("diff needs two local files and accepts the short flag and locale", () => {
    for (const flag of ["--diff", "-d"]) {
      expect(parseArgs([flag, "a b", "new", "--locale", "ko"])).toEqual({ kind: "open", target: { kind: "local", path: "new", original: "a b" } })
      expect(parseArgs([flag, "one"]).kind).toBe("error")
      expect(parseArgs([flag, "a", "b", "c"]).kind).toBe("error")
      expect(parseArgs([flag, "--remote", "ssh-remote+host", "/a", "/b"]).kind).toBe("error")
    }
  })

  test("help", () => {
    expect(parseArgs(["-h"])).toEqual({ kind: "help" })
    expect(parseArgs(["--help"])).toEqual({ kind: "help" })
  })

  test("--remote ssh-remote+host and a path, as VS Code takes them", () => {
    expect(parseArgs(["--remote", "ssh-remote+me@box", "/srv/app"])).toEqual({
      kind: "open",
      target: { kind: "remote", host: "me@box", path: "/srv/app" },
    })
    expect(parseArgs(["--remote=ssh-remote+box", "/srv/my app"])).toEqual({
      kind: "open",
      target: { kind: "remote", host: "box", path: "/srv/my app" },
    })
  })

  test("--remote without a path opens the remote home folder", () => {
    expect(parseArgs(["--remote", "ssh-remote+box"])).toEqual({ kind: "open", target: { kind: "remote", host: "box", path: "" } })
  })

  test("--folder-uri vscode-remote://ssh-remote+host/path, percent-decoded", () => {
    expect(parseArgs(["--folder-uri", "vscode-remote://ssh-remote+me%40box/srv/my%20app"])).toEqual({
      kind: "open",
      target: { kind: "remote", host: "me@box", path: "/srv/my app" },
    })
    expect(parseArgs(["--folder-uri=vscode-remote://ssh-remote+box"])).toEqual({
      kind: "open",
      target: { kind: "remote", host: "box", path: "" },
    })
  })

  test("a host VS Code wrote as hex JSON", () => {
    const hex = Buffer.from(JSON.stringify({ hostName: "box", user: "me" })).toString("hex")
    expect(parseArgs(["--folder-uri", `vscode-remote://ssh-remote+${hex}/home/me`])).toEqual({
      kind: "open",
      target: { kind: "remote", host: "me@box", path: "/home/me" },
    })
    // Hex-looking names that are not JSON stay as they are.
    expect(parseArgs(["--remote", "ssh-remote+beef"])).toEqual({ kind: "open", target: { kind: "remote", host: "beef", path: "" } })
  })

  test("a file:// folder URI opens locally", () => {
    expect(parseArgs(["--folder-uri", "file:///tmp/my%20dir"])).toEqual({ kind: "open", target: { kind: "local", path: "/tmp/my dir" } })
  })

  test("errors name what is wrong", () => {
    expect(parseArgs(["--remote"])).toEqual({ kind: "error", message: "--remote needs an authority such as ssh-remote+user@host." })
    expect(parseArgs(["--remote", "wsl+Ubuntu"])).toEqual({ kind: "error", message: "Only ssh-remote+<host> remotes are supported, not wsl+Ubuntu." })
    expect(parseArgs(["--folder-uri", "vscode-remote://dev-container+x/a"]).kind).toBe("error")
    expect(parseArgs(["--remote", "ssh-remote+-oProxyCommand=x"]).kind).toBe("error")
    expect(parseArgs(["--remote", "ssh-remote+box", "relative/path"])).toEqual({
      kind: "error",
      message: "The remote folder must be an absolute path or start with ~: relative/path",
    })
    expect(parseArgs(["--bogus"])).toEqual({ kind: "error", message: "Unknown option --bogus. See vstui --help." })
  })
})

describe("hostError", () => {
  test("refuses what ssh would read as an option or a second word", () => {
    expect(hostError("me@box")).toBeNull()
    expect(hostError("box.example.com")).toBeNull()
    expect(hostError("")).toBe("Type a host, such as user@host.")
    expect(hostError("-oProxyCommand=sh")).toContain("cannot start with -")
    expect(hostError("a b")).toContain("cannot contain spaces")
  })
})

describe("--locale", () => {
  afterEach(() => setMessages("en", {}))

  test("is read before the rest, and the rest still opens", () => {
    expect(localeArg(["--locale", "ko", "src"])).toBe("ko")
    expect(localeArg(["--locale=ja"])).toBe("ja")
    expect(localeArg(["src"])).toBeNull()
    expect(parseArgs(["--locale", "ko", "src"])).toEqual({ kind: "open", target: { kind: "local", path: "src" } })
    expect(parseArgs(["--locale=ko", "--help"])).toEqual({ kind: "help" })
    expect(parseArgs(["--locale"])).toEqual({ kind: "error", message: "--locale needs a locale such as ko or zh-tw." })
  })
})

test("--text preserves local, remote and diff targets", () => {
  for (const args of [["project"], ["--remote", "ssh-remote+dev", "/work"], ["--diff", "a", "b"]]) {
    const result = parseArgs(args)
    if (result.kind !== "open") throw new Error("Expected a launch target")
    expect(parseArgs(["--text", ...args])).toEqual({ ...result, textOnly: true })
  }
})

describe("usage", () => {
  afterEach(() => setMessages("en", {}))

  test("names the forms, the options and the environment", () => {
    const text = usage()
    expect(text).toContain("Usage: vstui [folder | file]")
    expect(text).toContain("       vstui --remote ssh-remote+<host> [remote folder]")
    expect(text).toContain("--locale <locale>")
    expect(text).toContain("Kitty graphics protocol")
    expect(text).not.toContain("Sixel")
    expect(text).toContain("VSTUI_CONFIG_DIR")
    expect(text).toContain("argv.json")
    for (const line of text.split("\n")) expect(width(line), line).toBeLessThanOrEqual(78)
  })

  test("in another language its lines stay 78 cells wide", () => {
    setMessages("ja", {
      "Usage:": "使用法:",
      folder: "フォルダー",
      "Opens the folder, or the file and its folder. A file that does not exist yet is created when you save it.":
        "フォルダー、またはファイルとそのフォルダーを開きます。まだ存在しないファイルは保存したときに作成されます。",
    })
    const text = usage()
    expect(text).toContain("使用法: vstui [フォルダー | file]")
    expect(text).toContain("フォルダー、またはファイル")
    for (const line of text.split("\n")) expect(width(line), line).toBeLessThanOrEqual(78)
  })
})
