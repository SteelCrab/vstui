import { expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { providerProgram, type ProviderProgram } from "../src/provider-cli"
import { ProviderUpdates, readProviderRelease } from "../src/provider-updates"
import { tempDir } from "./temp"

function fixture(): ProviderProgram {
  const cli = join(tempDir("vstui-check-release-"), "fixture cli")
  writeFileSync(cli, [
    "#!/bin/sh", "set -eu", '[ "$PWD" = "$HOME" ]', '[ "$DISABLE_AUTOUPDATER" = 1 ]',
    'case "$*" in', '  --version) echo "2.1.9 (Claude Code)" ;;',
    '  doctor) echo "Auto-update channel: stable" ;;', "  *) exit 1 ;;", "esac",
  ].join("\n"), { mode: 0o700 })
  return providerProgram("claude", cli)!
}

test("release checks honor the Claude channel and read only known version feeds", async () => {
  const cli = fixture()
  const signal = new AbortController().signal
  for (const [provider, url, body] of [
    ["claude", "https://downloads.claude.ai/claude-code-releases/stable", "2.1.10\n"],
    ["codex", "https://registry.npmjs.org/@openai%2fcodex/latest", '{"version":"2.1.10"}'],
    ["opencode", "https://opencode.ai/update/api/latest/cli/npm", '{"version":"v2.1.10"}'],
  ] as const) {
    let requested = ""
    const result = await readProviderRelease(provider, cli, signal, async (endpoint, options) => {
      requested = endpoint
      expect(options.credentials).toBe("omit")
      expect(options.redirect).toBe("error")
      expect(options.signal).toBe(signal)
      return new Response(body)
    })
    expect(requested).toBe(url)
    expect(result).toBe("2.1.10")
  }
  if (["arm64", "x64"].includes(process.arch) && ["win32", "darwin", "linux"].includes(process.platform)) {
    const result = await readProviderRelease("antigravity", cli, signal, async url => {
      expect(url).toEndWith("/manifests/" + (process.platform === "win32" ? "windows" : process.platform)
        + "_" + (process.arch === "arm64" ? "arm64" : "amd64") + ".json")
      return Response.json({ version: "1.6.1", url: "https://example.invalid/fake" })
    })
    expect(result).toBe("1.6.1")
  }
})

test("Homebrew installations compare with the version their package manager can install", async () => {
  const signal = new AbortController().signal
  for (const [provider, path, source, body] of [
    ["opencode", "Cellar/opencode", "formula/opencode", { versions: { stable: "2.5.1" } }],
    ["codex", "Caskroom/codex", "cask/codex", { version: "0.179.0" }],
    ["claude", "Caskroom/claude-code", "cask/claude-code", { version: "2.1.310" }],
  ] as const) {
    const cli = { ...fixture(), program: "/test/" + path + "/1.0.0/bin/cli" }
    const latest = await readProviderRelease(provider, cli, signal, async url => {
      expect(url).toBe("https://formulae.brew.sh/api/" + source + ".json")
      return Response.json(body)
    })
    expect(latest).toBe("version" in body ? body.version : body.versions.stable)
  }
})

test("only strictly newer releases produce an action and checks coalesce until the installation changes", async () => {
  const cli = fixture()
  let calls = 0
  const updates = new ProviderUpdates(async () => { calls++; return "2.1.10" })
  const [first, second] = await Promise.all([updates.check("claude", cli), updates.check("claude", cli, "2.1.9")])
  expect(first).toEqual({ installed: "2.1.9", latest: "2.1.10" })
  expect(second).toEqual(first)
  expect(await updates.check("claude", cli, "2.1.10")).toBeUndefined()
  expect(await updates.check("claude", cli, "2.2.0")).toBeUndefined()
  expect(await updates.check("claude", cli, "broken")).toBeUndefined()
  expect(calls).toBe(1)
  updates.invalidate("claude")
  await updates.check("claude", cli, "2.1.9")
  await updates.check("claude", fixture(), "2.1.9")
  expect(calls).toBe(3)
  updates.stop()
})

test("bad release data, network errors and pending checks after shutdown never produce an update", async () => {
  const cli = fixture()
  for (const response of [
    new Response("unavailable", { status: 503 }), new Response("unparseable"),
    Response.json({ version: "5.0.0-beta" }), Response.json({ version: "5.0.0\nmalformed" }),
    Response.json({ version: "5.0.0", data: "x".repeat(131072) }),
  ]) {
    const updates = new ProviderUpdates((provider, program, signal) =>
      readProviderRelease(provider, program, signal, async () => response))
    expect(await updates.check("codex", cli, "1.0.0")).toBeUndefined()
  }
  const offline = new ProviderUpdates(async () => { throw new Error("offline") })
  expect(await offline.check("codex", cli, "1.0.0")).toBeUndefined()
  const pending = Promise.withResolvers<string>()
  const updates = new ProviderUpdates(() => pending.promise)
  const request = updates.check("codex", cli, "1.0.0")
  updates.stop()
  pending.resolve("5.0.0")
  expect(await request).toBeUndefined()
})
