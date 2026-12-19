import { expect, test } from "bun:test"
import { existsSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ModelUsageReader } from "../src/model-usage"
import { ProviderAccounts } from "../src/provider-accounts"
import { tempDir } from "./temp"

function fixture() {
  const dir = tempDir("vstui-quota-")
  const file = join(dir, "usage.json")
  const write = (data: unknown) => writeFileSync(file, JSON.stringify(data))
  const reader = new ModelUsageReader(join(dir, "settings.json"))
  const called = join(dir, "called")
  const cli = (result: string) => {
    const path = join(dir, "fake codex")
    writeFileSync(path, `#!/bin/sh
set -eu
echo x >> "${called}"
[ "$#" = 3 ] && [ "$1" = app-server ] && [ "$2" = --listen ] && [ "$3" = stdio:// ] || exit 1
[ "$PWD" = "$HOME" ] || exit 1
IFS= read -r line
case "$line" in *'"method":"initialize"'*'"name":"vstui"'*) ;; *) exit 2 ;; esac
echo '{"id":1,"result":{}}'
IFS= read -r line
[ "$line" = '{"method":"initialized"}' ] || exit 3
IFS= read -r line
[ "$line" = '{"id":2,"method":"account/rateLimits/read","params":{}}' ] || exit 4
echo '{"method":"unrelated"}'
${result}
`, { mode: 0o700 })
    return path
  }
  return { dir, file, reader, write, cli, called }
}

test("missing data stays unknown, local reads are cached and manual refresh bypasses cache", async () => {
  const { reader, write } = fixture()
  expect(await reader.read()).toEqual({ items: [], updatedAt: null })
  write({ providers: [
    { name: "Claude", usedPercent: 0 },
    { name: "Copilot", used: 1, limit: 8, resetsAt: 4102444800 },
    { name: "Other", usedPercent: null },
    { name: "Expired", usedPercent: 75, resetsAt: 1 },
  ], rateLimits: { primary: { usedPercent: 100 } } })
  expect((await reader.read()).items).toEqual([])
  const snapshot = await reader.read(true)
  expect(snapshot.updatedAt).toBeGreaterThan(0)
  expect(snapshot.error).toBeUndefined()
  expect(snapshot.items).toEqual([
    { name: "Claude", percent: 0 },
    { name: "Copilot", percent: 12.5, resetsAt: 4102444800 },
    { name: "Other", percent: null },
    { name: "Expired", percent: null, resetsAt: 1 },
    { name: "OpenAI", percent: 100 },
  ])
})

test("invalid rows and expired measurements cannot fabricate usage", async () => {
  const { reader, write } = fixture()
  write({ providers: [
    { name: "Provider", usedPercent: 40 },
    { name: "provider", usedPercent: 50 },
    { name: "A", usedPercent: 101 },
    { name: "B", usedPercent: -1 },
    { name: "C", used: 12, limit: 0 },
    { name: "D", usedPercent: "3" },
    { name: "E", usedPercent: 3, resetsAt: "bad" },
    { name: "F\u001b[2m", usedPercent: 1 },
    null,
  ], rateLimits: { primary: null } })
  const snapshot = await reader.read()
  expect(snapshot.error).toContain("providers[1]")
  expect(snapshot.items).toEqual([{ name: "Provider", percent: 40 }, { name: "OpenAI", percent: null }])
})

test("the reader rejects oversized, linked and malformed files without disclosing their contents", async () => {
  const { reader, file, dir } = fixture()
  writeFileSync(file, "private-content")
  const broken = await reader.read()
  expect(broken.error).toContain("usage.json")
  expect(broken.error).not.toContain("private-content")
  writeFileSync(file, " ".repeat(65536) + '{"providers":[]}')
  expect((await reader.read(true)).error).toBeDefined()
  const linked = join(dir, "other.json")
  writeFileSync(linked, '{"providers":[{"name":"Other","usedPercent":1}]}')
  const second = fixture()
  symlinkSync(linked, second.file)
  expect((await second.reader.read()).items).toEqual([])
})

test("only explicit refresh starts Codex, reads its primary quota and merges it with local data", async () => {
  const { reader, write, cli, called } = fixture()
  const path = cli(`echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":35,"resetsAt":null}}}}'`)
  write({ providers: [{ name: "A", usedPercent: 1 }, { name: "OpenAI", usedPercent: 3 }] })
  expect((await reader.read(false, path)).items[1]?.percent).toBe(3)
  expect(existsSync(called)).toBe(false)
  const request = reader.read(true, path)
  expect(reader.read(true, path)).toBe(request)
  expect((await request).items).toEqual([{ name: "A", percent: 1 }, { name: "OpenAI", percent: 35 }])
  expect((await reader.read()).items[1]?.percent).toBe(35)
  expect((await reader.read()).items[1]).not.toHaveProperty("resetsAt")
})

test("Codex errors, malformed replies and missing or relative programs leave local quota intact", async () => {
  const { reader, write, cli, dir } = fixture()
  write({ providers: [{ name: "Local", usedPercent: 95 }] })
  for (const path of ["./codex", join(dir, "missing"), cli(`echo '{"id":2,"error":{"message":"private-content"}}'`)]) {
    const snapshot = await reader.read(true, path)
    expect(snapshot.items).toEqual([{ name: "Local", percent: 95 }])
    expect(JSON.stringify(snapshot)).not.toContain("private-content")
  }
  for (const response of ["not JSON", '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":12,"resetsAt":1}}}}']) {
    expect((await reader.read(true, cli(`echo '${response}'`))).items).toEqual([{ name: "Local", percent: 95 }])
  }
})

test("a stalled Codex refresh terminates and releases the shared request", async () => {
  const { reader, cli } = fixture()
  const stalled = cli("IFS= read -r line")
  expect((await reader.read(true, stalled)).items).toEqual([])
  expect((await reader.read(true)).items).toEqual([])
}, 7000)

test("multiple usage windows and separate local accounts coexist without duplicates", async () => {
  const { reader, write, dir } = fixture()
  const accounts = new ProviderAccounts(join(dir, "settings.json"))
  const first = accounts.add("claude", "Team").id
  const second = accounts.add("claude", "Personal").id
  const firstWindow = { name: "Claude", accountId: first, window: "5h", usedPercent: 1 }
  write({ providers: [
    firstWindow, { ...firstWindow, window: "weekly", usedPercent: 2 },
    { ...firstWindow, accountId: second, usedPercent: 3 },
    { ...firstWindow, accountId: "../injected" }, { ...firstWindow, window: "a\nb" }, firstWindow,
  ] })
  const snapshot = await reader.read()
  expect(snapshot.error).toContain("providers[3]")
  expect(snapshot.items).toEqual([
    { name: "Claude", accountId: first, window: "5h", percent: 1 },
    { name: "Claude", accountId: first, window: "weekly", percent: 2 },
    { name: "Claude", accountId: second, window: "5h", percent: 3 },
  ])
})

test("switching Codex profiles isolates cached and in-flight quota, preserves both live windows", async () => {
  const { reader, cli, dir } = fixture()
  const accounts = new ProviderAccounts(join(dir, "settings.json"))
  const first = accounts.add("codex", "Team").id
  const second = accounts.add("codex", "Personal").id
  const firstHome = accounts.directory(first)
  const secondHome = accounts.directory(second)
  const path = cli(`case "$CODEX_HOME" in
    "${firstHome}") echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":3,"windowDurationMins":300,"resetsAt":4102444800},"secondary":{"usedPercent":21,"windowDurationMins":10080,"resetsAt":4102455000}}}}' ;;
    "${secondHome}") echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":7,"windowDurationMins":300}}}}' ;;
    *) exit 8 ;;
  esac`)
  const firstRequest = reader.read(true, path, firstHome)
  const secondRequest = reader.read(true, path, secondHome)
  expect((await firstRequest).items).toEqual([
    { name: "OpenAI", accountId: first, window: "5h", percent: 3, resetsAt: 4102444800 },
    { name: "OpenAI", accountId: first, window: "weekly", percent: 21, resetsAt: 4102455000 },
  ])
  const secondSnapshot = await secondRequest
  expect(secondSnapshot.items).toEqual([{ name: "OpenAI", accountId: second, window: "5h", percent: 7 }])
  expect(await reader.read(false, undefined, secondHome)).toBe(secondSnapshot)
  expect((await reader.read()).items).toEqual([])
})

test("a local Codex quota snapshot reports provider-supplied primary and secondary durations", async () => {
  const { reader, write } = fixture()
  write({ rateLimits: {
    primary: { usedPercent: 13, windowDurationMins: 300, resetsAt: 4102444800 },
    secondary: { usedPercent: 9, windowDurationMins: 10080 },
  } })
  expect((await reader.read()).items).toEqual([
    { name: "OpenAI", percent: 13, window: "5h", resetsAt: 4102444800 },
    { name: "OpenAI", percent: 9, window: "weekly" },
  ])
})

test("alias names merge with live Codex data and invalid profile paths never trigger the CLI", async () => {
  const { reader, write, cli, called } = fixture()
  write({ providers: [{ name: "Codex", usedPercent: 1 }] })
  const path = cli(`echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":6}}}}'`)
  expect((await reader.read(true, path, "../other")).items).toEqual([{ name: "Codex", percent: 1 }])
  expect(existsSync(called)).toBe(false)
  expect((await reader.read(true, path)).items).toEqual([{ name: "OpenAI", percent: 6 }])
})
