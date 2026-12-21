import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createHash } from "node:crypto"
import type { RemoteSshSettings } from "@vstui/protocol"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  connectRemote,
  installScript,
  lastLines,
  probeScript,
  RemoteError,
  remotePathWord,
  serverScript,
  shellQuote,
  sshArgs,
  type RemoteSession,
} from "../src/ssh"
import type { From, LinkState } from "../src/remote-link"
import { killGroup } from "../src/rpc"
import { latestServer, serverTarget } from "../src/server-release"
import type { ReleaseRequest } from "../src/update"
import { fakeSsh, removeFakes, type FakeSsh } from "./fake-ssh"
import { tempDir } from "./temp"

// Each connection copies the debug server binary to the fake remote home.
setDefaultTimeout(30_000)

const offline = async () => new Response(null, { status: 503 })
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
  const logPath = join(tempDir("vstui-ssh-log-"), "ssh.log")
  const session = await connectRemote({
    host: "me@box",
    path,
    settings: settings(ssh, more),
    localServer: SERVER,
    releaseRequest: offline,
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

// A synthetic ELF header followed by one program header. Never executed.
function linuxImage(machine: number) {
  const data = Buffer.alloc(120)
  data.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])
  data.writeUInt16LE(3, 16)
  data.writeUInt16LE(machine, 18)
  data.writeUInt32LE(1, 20)
  data.writeBigUInt64LE(0x400080n, 24)
  data.writeBigUInt64LE(64n, 32)
  data.writeUInt16LE(64, 52)
  data.writeUInt16LE(56, 54)
  data.writeUInt16LE(1, 56)
  return data
}

describe("separate Linux server builds", () => {
  const originalHome = process.env.HOME
  const localArch = Bun.spawnSync(["uname", "-m"]).stdout.toString().trim()
  const targets = [
    { dir: "linux-arm64", arch: "aarch64", machine: 183 },
    { dir: "linux-x64", arch: "x86_64", machine: 62 },
  ].filter(target => process.platform !== "linux" || target.arch !== localArch)
  const target = targets[0]!
  let home: string
  beforeEach(() => { process.env.HOME = home = tempDir("vstui-ssh-local-") })
  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
  })

  function provision(image: Buffer, dir = target.dir): string {
    const folder = join(home, ".vstui", "servers", dir)
    mkdirSync(folder, { recursive: true })
    const path = join(folder, "vstui-server")
    writeFileSync(path, image, { mode: 0o700 })
    return path
  }

  // Capture the exact bytes sent to ssh. Substitute a native executable for
  // the fake host's version check and RPC handshake on this test machine.
  function host(arch = target.arch, executable = SERVER) {
    return fakeSsh({
      uname: { os: "Linux", arch },
      before: `case "$*" in *"cat >"*) cat > ${shellQuote(join(home, "upload"))}; exec < ${shellQuote(executable)} ;; esac`,
    })
  }

  for (const { arch, dir, machine } of targets) {
    test(`uploads the prepared ${dir} executable and opens the project`, async () => {
      const ssh = host(arch)
      const image = linuxImage(machine)
      const file = provision(image, dir)
      const project = remoteFolder(ssh, "project")
      const session = await connectRemote({
        host: "me@box", path: "~/project", settings: settings(ssh), localServer: SERVER, logPath: join(home, "log"),
        releaseRequest: offline,
        onProgress: text => {
          if (text.startsWith("Installing")) {
            renameSync(file, file + ".original")
            writeFileSync(file, "a different file")
          }
        },
      })
      sessions.push(session)
      expect(readFileSync(join(home, "upload"))).toEqual(image)
      expect(session.init.root).toBe(project)
      expect(ssh.calls()).toHaveLength(3)
      // The remote version is now correct. No new upload is needed.
      const { progress } = await connect(ssh, "")
      expect(progress).not.toContain("Installing vstui-server on me@box…")
      expect(ssh.calls()).toHaveLength(5)
    })
  }

  test("a server reporting the wrong version leaves the previous installation intact", async () => {
    provision(linuxImage(target.machine))
    const candidate = join(home, "candidate")
    writeFileSync(candidate, "#!/bin/sh\necho wrong-version\n")
    const ssh = host(target.arch, candidate)
    const dir = remoteFolder(ssh, ".vstui/bin")
    const previous = "#!/bin/sh\necho previous-version\n"
    writeFileSync(installed(ssh), previous, { mode: 0o700 })
    expect(await failure(ssh, "")).toContain("Unexpected vstui-server version")
    expect(readFileSync(installed(ssh), "utf8")).toBe(previous)
    expect(readdirSync(dir).sort()).toEqual(["hello.txt", "vstui-server"])
    expect(ssh.calls()).toHaveLength(2)
  })

  test("installServer off, unrecognized platforms and path-like names never upload files", async () => {
    provision(linuxImage(target.machine))
    const off = host()
    expect(await failure(off, "", { installServer: false })).toContain("remote.SSH.installServer is off")
    expect(off.calls()).toHaveLength(1)
    for (const ssh of [host("../" + target.dir), host("arm64/../" + target.arch), fakeSsh({ uname: { os: "Other", arch: target.arch } })]) {
      expect(await failure(ssh, "")).toContain("Put a vstui-server built for")
      expect(ssh.calls()).toHaveLength(1)
    }
    expect(existsSync(join(home, "upload"))).toBe(false)
  })

  for (const invalid of ["missing", "not executable", "truncated", "wrong platform", "wrong CPU", "shared library", "symlink", "directory symlink"]) {
    test("rejects a separate build before upload: " + invalid, async () => {
      const ssh = host()
      const image = linuxImage(target.machine)
      if (invalid === "wrong platform") image[7] = 9
      if (invalid === "wrong CPU") image.writeUInt16LE(target.machine === 183 ? 62 : 183, 18)
      if (invalid === "shared library") image.writeBigUInt64LE(0n, 24)
      if (invalid !== "missing") {
        const file = provision(invalid === "truncated" ? image.subarray(0, 64) : image)
        if (invalid === "not executable") chmodSync(file, 0o600)
        if (invalid.endsWith("symlink")) {
          const path = invalid === "symlink" ? file : join(home, ".vstui", "servers")
          renameSync(path, path + ".real")
          symlinkSync(path + ".real", path)
        }
      }
      expect(await failure(ssh, "")).toContain("Put a vstui-server built for")
      expect(ssh.calls()).toHaveLength(1)
      expect(existsSync(join(home, "upload"))).toBe(false)
    })
  }
})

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
    const attach = { token: "0123456789abcdef0123456789abcdef", from: "new" as const }
    for (const script of [probeScript("~/my tools/it's"), installScript("~/a b"), serverScript("~/my tools/it's"), serverScript("~/my tools/it's", attach)]) {
      expect(script).not.toContain("\n")
      expect(sshArgs(s, "box", script).at(-1)).not.toContain("\n")
    }
  })

  test("login PATH preserves spaces, skips relative paths and never consumes RPC input or prints a banner", () => {
    const home = tempDir("vstui-login-")
    const bin = join(home, "my tools")
    mkdirSync(bin)
    const shell = join(home, "bash")
    writeFileSync(shell, `#!/bin/sh
echo "login banner"
cat
export PATH=".:$HOME/my tools:project-bin::$PATH"
exec /bin/sh -c "$2"
`, { mode: 0o755 })
    writeFileSync(join(bin, "fake-cli"), "#!/bin/sh\nprintf 'agent: '; cat\n", { mode: 0o755 })
    writeFileSync(join(home, "server"), "#!/bin/sh\necho \"$PATH\"; fake-cli\n", { mode: 0o755 })
    const result = Bun.spawnSync(["sh", "-c", serverScript("~/server")], {
      env: { SHELL: shell, HOME: home, PATH: "/usr/bin:/bin" }, stdin: Buffer.from("request"),
    })
    expect(result.exitCode).toBe(0)
    const lines = result.stdout.toString().split("\n")
    const paths = lines[0]!.split(":")
    expect(paths[0]).toBe(bin)
    expect(paths.every(path => path.startsWith("/"))).toBe(true)
    expect(lines.slice(1)).toEqual(["agent: request"])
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
    expect(progress[0]).toBe("Connecting to me@box…")
    expect(progress.at(-1)).toBe("Installing vstui-server on me@box…")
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
    expect(progress).not.toContain("Installing vstui-server on me@box…")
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
      logPath: join(tempDir("vstui-ssh-log-"), "ssh.log"),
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
      logPath: join(tempDir("vstui-ssh-log-"), "ssh.log"),
      signal: controller.signal,
    }).catch((e: unknown) => e)
    expect((err as Error).message).toBe("Cancelled the connection to box.")
    // Waiting for ssh would take 10 s.
    expect(Date.now() - started).toBeLessThan(5000)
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

  test("kill ends the connection and fails later calls", async () => {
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

/** Waits until `done` holds; fails after 20 s. */
async function waitFor(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what)
    await Bun.sleep(20)
  }
}

function track(session: RemoteSession): LinkState["kind"][] {
  const states: LinkState["kind"][] = []
  session.onState((state) => states.push(state.kind))
  return states
}

describe("a session that outlives the connection", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef"

  test("the script asks the server first: an older one runs as before, and a lost session is gone", () => {
    const home = tempDir("vstui-attach-")
    const server = join(home, "server")
    const run = (from: From) =>
      Bun.spawnSync(["sh", "-c", serverScript("~/server", { token: TOKEN, from })], {
        env: { HOME: home, PATH: "/usr/bin:/bin" }, stdin: "ignore",
      }).stdout.toString()
    // An older server knows no --capabilities: it would serve its stdin.
    writeFileSync(server, `#!/bin/sh\necho "old $*"\n`, { mode: 0o755 })
    expect(run("new")).toBe('{"attach":"none"}\nold \n')
    expect(run(7)).toBe('{"attach":"gone"}\n')
    writeFileSync(server, `#!/bin/sh\n[ "$1" = --capabilities ] && { echo attach; exit 0; }\necho "new $*"\n`, { mode: 0o755 })
    expect(run("new")).toBe(`new --attach ${TOKEN} new\n`)
    expect(run(7)).toBe(`new --attach ${TOKEN} 7\n`)
    expect(run("plain")).toBe('{"attach":"none"}\nnew \n')
    expect(() => serverScript("~/server", { token: "../../x", from: "new" })).toThrow()
    expect(() => serverScript("~/server", { token: TOKEN, from: 1.5 })).toThrow()
  })

  test("a dropped connection comes back to the same session, with what the agent wrote meanwhile", async () => {
    const ssh = fakeSsh()
    const dir = remoteFolder(ssh, "proj")
    const config = join(ssh.home, ".config/vstui")
    mkdirSync(config, { recursive: true })
    const agent = ["sh", "-c", "echo started; sleep 2; echo finished"]
    writeFileSync(join(config, "settings.json"), JSON.stringify({ "agents.provider": "custom", "agents.customCommand": agent }))
    const { session } = await connect(ssh, dir)
    const states = track(session)
    let text = ""
    let done = false
    session.client.on("agents/event", ({ event }) => {
      if (event.type === "text") text += event.text
      if (event.type === "done") done = true
    })
    await session.client.call("agents/send", { prompt: "hi", bufferId: null })
    // The network drops: ssh ends without a shutdown.
    killGroup(session.pid, "SIGKILL")
    await waitFor("the connection back", () => states.includes("connected"))
    expect(states[0]).toBe("reconnecting")
    await waitFor("the end of the turn", () => done)
    // Every line once, also those written while no one was connected.
    expect(text).toBe("started\nfinished\n")
    const list = await session.client.call("fs/list", { path: dir })
    expect(list.entries.map((e) => e.name)).toEqual(["hello.txt"])
    const attaches = ssh.calls().filter((call) => call.includes("--attach"))
    expect(attaches).toHaveLength(2)
    expect(attaches[1]).not.toContain(" new ")
  })

  test("while the host cannot be reached it tries again, and Reconnect tries at once", async () => {
    const down = join(tempDir("vstui-network-"), "down")
    const ssh = fakeSsh({ before: `[ -e '${down}' ] && { echo 'ssh: connect to host box port 22: Network is unreachable' >&2; exit 255; }` })
    const { session } = await connect(ssh, "")
    const states = track(session)
    const tries: number[] = []
    session.onState((state) => {
      if (state.kind === "reconnecting" && state.retryAt === null) tries.push(state.attempt)
    })
    writeFileSync(down, "")
    killGroup(session.pid, "SIGKILL")
    await waitFor("a second try", () => tries.length >= 2)
    const failed = await session.client.call("settings/get", {}).then(() => null, (e: Error) => e)
    expect(failed?.message).toBe("Reconnecting to me@box…")
    rmSync(down)
    session.retryNow()
    await waitFor("the connection back", () => states.at(-1) === "connected")
    expect(tries).toEqual(tries.map((_, i) => i + 1))
    expect((await session.client.call("settings/get", {})).user).toBeDefined()
  })

  test("a host that cannot keep a session still opens the folder, without coming back after a drop", async () => {
    // No folder for the sockets can be made there, even by root.
    const ssh = fakeSsh({ before: "export XDG_RUNTIME_DIR=/dev/null" })
    const { session } = await connect(ssh, "")
    expect(session.init.root).toBe(ssh.home)
    expect(readFileSync(session.logPath, "utf8")).toContain("vstui-server --attach: ")
    const states = track(session)
    killGroup(session.pid, "SIGKILL")
    await session.exited
    expect(states).toEqual(["closed"])
  })

  test("a session that ended on the host is not restored", async () => {
    const ssh = fakeSsh()
    const { session } = await connect(ssh, "")
    const states = track(session)
    // As the grace time running out would: the server ends, and ssh with it.
    await session.client.call("shutdown", {})
    await session.exited
    expect(states.at(-1)).toBe("closed")
    const err = await session.client.call("settings/get", {}).then(() => null, (e: Error) => e)
    expect(err?.message).toContain("exited")
  })

  test("an older server opens the folder as before, and a drop ends it", async () => {
    const ssh = fakeSsh()
    writeFileSync(join(ssh.home, "old-server"), `#!/bin/sh\n[ "$1" = --capabilities ] && exit 0\nexec '${SERVER}' "$@"\n`, { mode: 0o755 })
    const { session } = await connect(ssh, "", { serverPath: "~/old-server", installServer: false })
    expect(session.init.root).toBe(ssh.home)
    const states = track(session)
    killGroup(session.pid, "SIGKILL")
    await session.exited
    expect(states).toEqual(["closed"])
  })
})

describe("official SSH server releases", () => {
  const latest = "https://api.github.com/repos/SteelCrab/vstui/releases/latest"
  const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
  const linux = serverTarget("Linux", "aarch64", "glibc")!

  /** A standalone launcher with the gzip member written by package-release.py. */
  async function bundle(server: Uint8Array, path = "bin/vstui-server") {
    const archive = await new Bun.Archive({ [path]: server }).bytes()
    const gzip = Bun.gzipSync(archive, { level: 1 })
    gzip[3] = 8 // FNAME
    return Buffer.concat([Buffer.from("launcher"), gzip.subarray(0, 10), Buffer.from("runtime.tar\0"), gzip.subarray(10), Buffer.from("trailer")])
  }

  function release(name: string, version: string, launcher: Buffer<ArrayBuffer>, digest = hash(launcher)) {
    const calls: string[] = []
    const request: ReleaseRequest = async (url, init) => {
      calls.push(url)
      expect(init).toMatchObject({ credentials: "omit", redirect: "manual", tls: { rejectUnauthorized: true } })
      if (url === latest) return Response.json({
        tag_name: "v" + version, draft: false, prerelease: false,
        assets: [{ state: "uploaded", name, size: launcher.length, digest: "sha256:" + digest }],
      })
      expect(url).toBe("https://github.com/SteelCrab/vstui/releases/download/v" + version + "/" + name)
      return new Response(launcher)
    }
    return { request, calls }
  }

  test("selects a fixed release asset for the SSH host's CPU, OS and C library", () => {
    expect(serverTarget("Linux", "arm64", "musl")?.name).toBe("vstui-aarch64-linux-musl")
    expect(serverTarget("Linux", "aarch64", "glibc")?.name).toBe("vstui-aarch64-linux-glibc")
    expect(serverTarget("Linux", "x86_64", "musl")?.name).toBe("vstui-x86_64-linux-musl")
    expect(serverTarget("Linux", "amd64", "glibc")?.name).toBe("vstui-x86_64-linux-glibc")
    expect(serverTarget("Darwin", "arm64")?.name).toBe("vstui-aarch64-macos")
    expect(serverTarget("Darwin", "x86_64")).toBeUndefined()
    expect(serverTarget("Linux", "aarch64", "unknown")).toBeUndefined()
    expect(serverTarget("Linux", "../x86_64", "glibc")).toBeUndefined()
  })

  test("a reconnect always checks for a new release, including same-version replacements", async () => {
    const server = linuxImage(183)
    const build = release(linux.name, "8.7.6", await bundle(server))
    const remote = new Map<string, string>()
    const initial = await latestServer(linux, remote, build.request)
    expect(initial?.bytes).toEqual(server)
    remote.set("version", "vstui-server 8.7.6")
    remote.set("sha256", hash(server))
    expect(await latestServer(linux, remote, build.request)).toEqual({ version: "8.7.6" })
    expect(build.calls.filter(url => url === latest)).toHaveLength(2)
    expect(build.calls).toHaveLength(3)

    const revised = Buffer.concat([server, Buffer.from("revised")])
    const replacement = release(linux.name, "8.7.6", await bundle(revised))
    expect((await latestServer(linux, remote, replacement.request))?.bytes).toEqual(revised)
    const newer = release(linux.name, "8.7.7", await bundle(revised))
    expect((await latestServer(linux, remote, newer.request))?.version).toBe("8.7.7")
    expect(newer.calls).toHaveLength(2)
  })

  test("only unavailable metadata allows offline fallback, never cancellation or a bad release", async () => {
    const remote = new Map<string, string>()
    expect(await latestServer(linux, remote, offline)).toBeUndefined()
    expect(await latestServer(linux, remote, async () => { throw new Error("offline") })).toBeUndefined()
    const cancelled = AbortSignal.abort(new Error("cancelled"))
    await expect(latestServer(linux, remote, offline, cancelled)).rejects.toThrow("cancelled")
    const draft = async () => Response.json({ tag_name: "v1.0.0", draft: true, prerelease: false })
    await expect(latestServer(linux, remote, draft)).rejects.toThrow("Expected a stable release")
    const missing = async () => Response.json({ tag_name: "v1.0.0", draft: false, prerelease: false, assets: [] })
    await expect(latestServer(linux, remote, missing)).rejects.toThrow("Invalid release asset")
  })

  test("wrong hashes, missing servers and wrong CPUs fail before the SSH upload", async () => {
    const image = linuxImage(183)
    for (const [asset, error] of [
      [release(linux.name, "9.0.0", await bundle(image), "0".repeat(64)), "checksum mismatch"],
      [release(linux.name, "9.0.0", await bundle(image, "wrong/path")), "Invalid server"],
      [release(linux.name, "9.0.0", await bundle(linuxImage(62))), "Wrong server platform"],
      [release(linux.name, "9.0.0", image), "Missing runtime"],
    ] as const) {
      await expect(latestServer(linux, new Map(), asset.request)).rejects.toThrow(error)
    }
  })

  test("checks the received checksum before executing the candidate or replacing an existing installation", () => {
    const dir = tempDir("vstui-ssh-hash-")
    const path = join(dir, "server")
    writeFileSync(path, "kept")
    const result = Bun.spawnSync(["sh", "-c", installScript(path, "vstui-server 1.2.3", "0".repeat(64))], {
      cwd: dir, stdin: Buffer.from("#!/bin/sh\ntouch ran\necho vstui-server 1.2.3\n"),
    })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain("checksum mismatch")
    expect(readFileSync(path, "utf8")).toBe("kept")
    expect(readdirSync(dir)).toEqual(["server"])
  })

  test("installs the bundled server through SSH, verifies the handshake, and leaves manual installs alone", async () => {
    const ssh = fakeSsh()
    const os = Bun.spawnSync(["uname", "-s"]).stdout.toString().trim()
    const arch = Bun.spawnSync(["uname", "-m"]).stdout.toString().trim()
    const probe = Bun.spawnSync(["sh", "-c", probeScript(installed(ssh))]).stdout.toString()
    const target = serverTarget(os, arch, probe.match(/^libc=(.+)$/m)?.[1])
    if (!target) return
    const version = Bun.spawnSync([SERVER, "--version"]).stdout.toString().trim().split(" ")[1]!
    // Rust debug symbols on Linux can be larger than the server size limit.
    const executable = os === "Linux" ? join(ssh.home, "stripped-server") : SERVER
    if (os === "Linux") expect(Bun.spawnSync(["strip", "--strip-debug", "-o", executable, SERVER]).exitCode).toBe(0)
    const server = readFileSync(executable)
    const asset = release(target.name, version, await bundle(server))
    const open = async (installServer: boolean) => {
      const session = await connectRemote({
        host: "box", path: "~", settings: settings(ssh, { installServer }), localServer: "/unused",
        logPath: join(ssh.home, "log"), releaseRequest: asset.request,
      })
      sessions.push(session)
      return session.init
    }
    remoteFolder(ssh, ".vstui/bin")
    writeFileSync(installed(ssh), "#!/bin/sh\necho vstui-server " + version + "\n", { mode: 0o700 })
    expect((await open(true)).serverVersion).toBe(version)
    expect(hash(readFileSync(installed(ssh)))).toBe(hash(server))
    expect((await open(true)).root).toBe(ssh.home)
    expect((await open(false)).serverVersion).toBe(version)
    expect(asset.calls).toHaveLength(3)
    expect(ssh.calls().filter(call => call.includes("cat >"))).toHaveLength(1)
  })
})
