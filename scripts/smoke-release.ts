// Run inside the bundled runtime with vstui --self-test.
import { strict as assert } from "node:assert"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const windows = process.platform === "win32"
const suffix = windows ? ".exe" : ""
const version = (await Bun.file("app/package.json").json()).version
const exe = process.argv[2]!
assert.ok(exe, "Missing launcher path")
const bin = resolve("bin/vstui-server" + suffix)
const cwd = mkdtempSync(join(tmpdir(), "vstui smoke "))
const env = { ...process.env, VSTUI_CONFIG_DIR: cwd, VSTUI_NO_DEFAULT_LANGUAGE_SERVERS: "1" }
const load = (name: string) => import(pathToFileURL(resolve("app/src/" + name + ".ts")).href)
const run = (...cmd: string[]) => {
  const result = Bun.spawnSync(cmd, { env, cwd, timeout: 15000 })
  assert.equal(result.exitCode, 0, result.stderr.toString())
  return result.stdout.toString().trim()
}
try {
  assert.equal(run(exe, "--version"), "vstui " + version)
  assert.equal(run(bin, "--version"), "vstui-server " + version)
  const help = run(exe, "--locale", "en", "--help")
  assert.match(help, /Usage: vstui/)
  assert.match(help, /--update/)
  assert.match(run(exe, "--locale", "ko", "--help"), /사용법/)
  const { mermaidPicture } = await load("mermaid")
  const picture = await mermaidPicture("graph LR;A-->B;")
  assert.ok(picture?.bytes.length > 100, "Missing native image renderer")
  const { spawnServer } = await load("rpc")
  const server = spawnServer(bin, cwd, join(cwd, "server.log"), env)
  const timeout = setTimeout(() => {
    server.kill()
    throw Error("Timed out waiting for the packaged terminal")
  }, 20000)
  try {
    await server.client.call("initialize", { root: cwd })
    const settings = await server.client.call("settings/get", {})
    assert.equal(settings.effective["update.auto"], true)
    const done = Promise.withResolvers<number>()
    let output = ""
    server.client.on("terminal/output", ({ data }) => output += data)
    server.client.on("terminal/exit", ({ code }) => done.resolve(code))
    const command = windows ? ["cmd.exe", "/d", "/c", "echo vstui-ok"] : ["/bin/sh", "-c", "echo vstui-ok"]
    await server.client.call("terminal/create", { cols: 80, rows: 24, command, tap: true })
    assert.equal(await done.promise, 0)
    assert.match(output, /vstui-ok/)
  } finally {
    clearTimeout(timeout)
    await server.stop()
  }
  console.log("Verified", version, process.platform, process.arch, "CLI, locales, graphics, RPC, terminal")
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
