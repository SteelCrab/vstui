import { describe, expect, test } from "bun:test"
import { hostError, parseArgs } from "../src/cli"

describe("parseArgs", () => {
  test("no argument opens the current folder; one opens that folder or file", () => {
    expect(parseArgs([])).toEqual({ kind: "open", target: { kind: "local" } })
    expect(parseArgs(["src/a.rs"])).toEqual({ kind: "open", target: { kind: "local", path: "src/a.rs" } })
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
