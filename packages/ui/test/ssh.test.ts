import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { RemoteSshSettings } from "@vstui/protocol"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import {
  connectRemote,
  installScript,
  lastLines,
  probeScript,
  RemoteError,
  remotePathWord,
  shellQuote,
  sshArgs,
  type RemoteSession,
} from "../src/ssh"
import { fakeSsh, removeFakes, type FakeSsh } from "./fake-ssh"

// Each connection copies the debug server binary to the fake remote home.
setDefaultTimeout(30_000)

const SERVER = join(import.meta.dir, "../../../target/debug/vstui-server")
const DEFAULT_PATH = "~/.vstui/bin/vstui-server"

function settings(ssh: FakeSsh, more: Partial<RemoteSshSettings> = {}): RemoteSshSettings {
  return { path: ssh.path, configFile: "", serverPath: DEFAULT_PATH, installServer: true, ...more }
}

let sessions: RemoteSession[] = []
afterEach(async () => {
  for (const s of sessions) await s.stop()
  sessions = []
  removeFakes()
})

async function connect(ssh: FakeSsh, path: string, more: Partial<RemoteSshSettings> = {}) {
  const progress: string[] = []
  const logPath = join(mkdtempSync(join(tmpdir(), "vstui-ssh-log-")), "ssh.log")
  const session = await connectRemote({
    host: "me@box",
    path,
    settings: settings(ssh, more),
    localServer: SERVER,
    logPath,
    onProgress: (text) => progress.push(text),
  })
  sessions.push(session)
  return { session, progress }
}

async function failure(ssh: FakeSsh, path: string, more: Partial<RemoteSshSettings> = {}): Promise<string> {
  const err = await connect(ssh, path, more).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(RemoteError)
  return (err as Error).message
}

/** A folder in the remote home with one file. */
function remoteFolder(ssh: FakeSsh, name: string): string {
  const dir = join(ssh.home, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "hello.txt"), "hi\n")
  return dir
}

const installed = (ssh: FakeSsh, rel = ".vstui/bin/vstui-server") => join(ssh.home, rel)

describe("quoting", () => {
  test("shellQuote keeps every char literal", () => {
    expect(shellQuote("a b")).toBe("'a b'")
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
    const r = Bun.spawnSync(["sh", "-c", `printf %s ${shellQuote(`$HOME "x" it's \`id\``)}`])
    expect(r.stdout.toString()).toBe(`$HOME "x" it's \`id\``)
  })

  test("remotePathWord expands only a leading ~", () => {
    expect(remotePathWord("~")).toBe(`"$HOME"`)
    expect(remotePathWord("~/a b/c")).toBe(`"$HOME"/'a b/c'`)
    expect(remotePathWord("/x/~/y")).toBe("'/x/~/y'")
    const r = Bun.spawnSync(["sh", "-c", `printf %s ${remotePathWord("~/it's here")}`], { env: { HOME: "/h" } })
    expect(r.stdout.toString()).toBe("/h/it's here")
  })

  test("sshArgs: no terminal, no password prompt, keepalives, the config file, the host, one sh -c word", () => {
    const s = { path: "ssh", configFile: "/cfg", serverPath: DEFAULT_PATH, installServer: true }
    const options = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"]
    expect(sshArgs(s, "me@box", "echo 'hi'")).toEqual(["ssh", ...options, "-F", "/cfg", "me@box", `sh -c 'echo '\\''hi'\\'''`])
    expect(sshArgs({ ...s, configFile: "" }, "box", "true")).toEqual(["ssh", ...options, "box", "sh -c 'true'"])
  })

  test("a relative or ~ config file is under the home folder, as the host list reads it", () => {
    const s = { path: "ssh", configFile: "cfg/ssh", serverPath: DEFAULT_PATH, installServer: true }
    expect(sshArgs(s, "box", "true")).toContain(join(homedir(), "cfg/ssh"))
    expect(sshArgs({ ...s, configFile: "~/x" }, "box", "true")).toContain(join(homedir(), "x"))
  })

  test("the remote command is one line, so a csh login shell takes it", () => {
    const s = { path: "ssh", configFile: "", serverPath: DEFAULT_PATH, installServer: true }
    for (const script of [probeScript("~/my tools/it's"), installScript("~/a b")]) {
      expect(script).not.toContain("\n")
      expect(sshArgs(s, "box", script).at(-1)).not.toContain("\n")
    }
  })

  test("lastLines joins the last non-blank lines", () => {
    expect(lastLines("a\n\nb\nc\nd\n")).toBe("b c d")
  })
})

describe("connectRemote", () => {
  test("installs the server when it is missing, then opens the folder", async () => {
    const ssh = fakeSsh()
    const dir = remoteFolder(ssh, "proj")
    const { session, progress } = await connect(ssh, dir)
    expect(progress).toEqual(["Connecting to me@box…", "Installing vstui-server on me@box…"])
    expect(statSync(installed(ssh)).size).toBe(statSync(SERVER).size)
    expect(statSync(installed(ssh)).mode & 0o111).not.toBe(0)
    expect(session.init.root).toBe(dir)
    const list = await session.client.call("fs/list", { path: session.init.root })
    expect(list.entries.map((e) => e.name)).toEqual(["hello.txt"])
    // One line per ssh run: no newline in any command.
    expect(ssh.calls()).toHaveLength(3)
    for (const call of ssh.calls()) expect(call).toStartWith("-T -o BatchMode=yes ")
  })

  test("does not install when the same version is there", async () => {
    const ssh = fakeSsh()
    await connect(ssh, "")
    const before = statSync(installed(ssh)).mtimeMs
    const { session, progress } = await connect(ssh, "")
    expect(progress).toEqual(["Connecting to me@box…"])
    expect(statSync(installed(ssh)).mtimeMs).toBe(before)
    // No path: the remote home folder.
    expect(session.init.root).toBe(ssh.home)
  })

  test("installs again when the version differs", async () => {
    const ssh = fakeSsh()
    mkdirSync(join(ssh.home, ".vstui/bin"), { recursive: true })
    writeFileSync(installed(ssh), "#!/bin/sh\necho vstui-server 0.0.1\n")
    chmodSync(installed(ssh), 0o755)
    const { progress } = await connect(ssh, "~")
    expect(progress).toContain("Installing vstui-server on me@box…")
    expect(statSync(installed(ssh)).size).toBe(statSync(SERVER).size)
  })

  test("a server path and a folder with a space and a quote", async () => {
    const ssh = fakeSsh()
    const dir = remoteFolder(ssh, `it's my "dir"`)
    const { session } = await connect(ssh, `~/it's my "dir"`, { serverPath: "~/my tools/vstui server" })
    expect(existsSync(installed(ssh, "my tools/vstui server"))).toBe(true)
    expect(session.init.root).toBe(dir)
    expect(existsSync(join(ssh.home, "my"))).toBe(false)
  })

  test("another platform is refused with where to put a matching server", async () => {
    const ssh = fakeSsh({ uname: { os: "Linux", arch: "riscv64" } })
    const message = await failure(ssh, "")
    expect(message).toContain("me@box runs Linux riscv64")
    expect(message).toContain(`Put a vstui-server built for Linux riscv64 at ${DEFAULT_PATH} on me@box.`)
    expect(existsSync(installed(ssh))).toBe(false)
  })

  test("a refused key says to use a key or ssh-agent", async () => {
    const ssh = fakeSsh({ before: `echo 'me@box: Permission denied (publickey).' >&2; exit 255` })
    const message = await failure(ssh, "")
    expect(message).toBe(
      "Could not connect to me@box: me@box: Permission denied (publickey). Use a key or ssh-agent: vstui cannot type a password (BatchMode=yes).",
    )
  })

  test("a host that ssh would read as an option never reaches ssh", async () => {
    const ssh = fakeSsh()
    const err = await connectRemote({
      host: "-oProxyCommand=touch /tmp/x",
      path: "",
      settings: settings(ssh),
      localServer: SERVER,
      logPath: join(mkdtempSync(join(tmpdir(), "vstui-ssh-log-")), "ssh.log"),
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RemoteError)
    expect((err as Error).message).toContain("cannot start with -")
    expect(ssh.calls()).toEqual([])
  })

  test("aborting stops the ssh process at work and fails the connection", async () => {
    const ssh = fakeSsh({ before: "sleep 10" })
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 200)
    const err = await connectRemote({
      host: "box",
      path: "",
      settings: settings(ssh),
      localServer: SERVER,
      logPath: join(mkdtempSync(join(tmpdir(), "vstui-ssh-log-")), "ssh.log"),
      signal: controller.signal,
    }).catch((e: unknown) => e)
    expect((err as Error).message).toBe("Cancelled the connection to box.")
    expect(Date.now() - started).toBeLessThan(3000)
  })

  test("a missing ssh program names the setting", async () => {
    const ssh = fakeSsh()
    const message = await failure({ ...ssh, path: "/no/such/ssh" }, "")
    expect(message).toBe("Cannot run /no/such/ssh. Set remote.SSH.path to the ssh program.")
  })

  test("with installServer off a missing server is an error", async () => {
    const ssh = fakeSsh()
    const message = await failure(ssh, "", { installServer: false })
    expect(message).toBe(`vstui-server is not on me@box at ${DEFAULT_PATH}, and remote.SSH.installServer is off.`)
  })

  test("a folder that is not there", async () => {
    const ssh = fakeSsh()
    const message = await failure(ssh, "/no/such/folder")
    expect(message).toStartWith("Cannot open /no/such/folder on me@box:")
  })

  test("a dropped connection ends the session and fails later calls", async () => {
    const ssh = fakeSsh()
    const { session } = await connect(ssh, "")
    session.kill()
    await session.exited
    const err = await session.client.call("settings/get", {}).then(
      () => null,
      (e: Error) => e,
    )
    expect(err?.message).toContain("exited")
  })

  test("ssh's stderr goes to the log", async () => {
    const ssh = fakeSsh({ before: "echo 'Warning: added host key' >&2" })
    const { session } = await connect(ssh, "")
    expect(readFileSync(session.logPath, "utf8")).toContain("Warning: added host key")
  })
})
